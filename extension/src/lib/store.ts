import type {
  CategorizeBatchSummary,
  Settings,
  ChargeRecord,
  ItemMatch,
  KeywordOverride,
} from "../types.js";
import { CODEC_ACCOUNT_EU_ID, DEFAULT_SETTINGS } from "../types.js";

// chrome.storage.local is the only persistence we use: machine-local,
// not synced, and survives popup close + browser restart until cleared.

const SETTINGS_KEY = "settings.v1";
const SESSION_KEY = "session.v1"; // session-scoped state: customers, items, matches
const CHECKPOINT_KEY = "analysis.checkpoint.v1";
const ACTIVE_ANALYSIS_KEY = "analysis.active.v1";
const AUDIT_KEY = "audit.v1"; // history of every Charged POST sent
// v1 stores a bare KeywordOverride[] array. v2 stores an envelope
// `{ version: 2, rules: KeywordOverride[] }`. See
// `docs/OVERRIDES-JSON-FORMAT.md`. `loadOverrides`/`saveOverrides` keep
// both shapes working transparently; new writes go to v2.
const OVERRIDES_KEY_V1 = "overrides.v1";
const OVERRIDES_KEY_V2 = "overrides.v2";

export async function loadSettings(): Promise<Settings> {
  const raw = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<Settings> | undefined;
  if (!stored || (stored.settingsVersion ?? 1) >= 2) return { ...DEFAULT_SETTINGS, ...stored };
  // Version 2 moved the default from an API key to the Claude subscription.
  // Applied once: a model picked afterwards is stored with the new version.
  const { model, modelReasoningEffort, clusteringEnabled, settingsVersion } = DEFAULT_SETTINGS;
  return { ...DEFAULT_SETTINGS, ...stored, model, modelReasoningEffort, clusteringEnabled, settingsVersion };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

// --- Session-scoped data ---------------------------------------------------

/**
 * Resolved firm identity for a txId or row. `accountEuId` is always a
 * UUID-shaped string (validated by the helpers in `lib/ai.ts`); `accountName`
 * is a display string only — the server keys by UUID. The `null` name
 * case happens when a row resolves to the HAR-confirmed Codec fallback
 * without a real customer behind it; UI substitutes "Codec".
 */
export type Firm = {
  accountEuId: string;
  accountName: string | null;
};

export interface SessionState {
  source?: "live" | "demo";
  loadId?: string;
  analysisId?: string;
  customers: Customer[];
  items: Item[];
  matches: ItemMatch[] | null;
  model: string | null;
  fetchedAt: string | null;
  /** Set of transactionIds already charged successfully (greyed out in the UI). */
  chargedIds: number[];
  /**
   * transactionIds the operator has explicitly removed from the table via
   * the per-row ✕ button. Filtered out of `buildKeywordRows` like
   * `chargedIds`, but never sent to the backend (no audit record). The
   * operator can re-run `/categorize` to get fresh suggestions; ids in
   * this list are still re-suggested by the AI if they appear in the
   * source data again.
   */
  ignoredIds: number[];
  /** Per-row firm overrides the operator has applied: keywordGroup → firm. */
  firmOverrides: Record<string, Firm>;
  /**
   * Per-transactionId firm reassignment. Set by the operator from the
   * per-row firm picker in the review table. Takes precedence over
   * `firmOverrides` and the AI suggestion. Lets the operator move
   * wrongly-suggested txIds to the correct firm without touching the
   * rest of the row.
   *
   * Map shape: `{ [transactionId]: { accountEuId, accountName } }`. Empty
   * object `{}` means "no per-tx reassignment yet"; each txId falls back
   * to the row-level override or the AI suggestion.
   */
  txFirmOverrides: Record<number, Firm>;
  /** Last /categorize run's per-batch summaries; survives a re-open of /analyze. */
  lastBatches?: CategorizeBatchSummary[];
  /** Total items in the last categorize run; used for the batch table header. */
  lastItemsCount?: number;
  /** Subset of items the user wants the AI to process. null = process all. */
  subset?: ItemSubset | null;
}

/**
 * User-chosen slice of session.items to feed the AI. Persisted so the
 * selection survives popup close / re-open. Stored as a half-open range
 * over the current unmatched-items list (which is sorted by the API).
 */
export type ItemSubset =
  | { mode: "all" }
  | { mode: "head"; count: number }
  | { mode: "tail"; count: number }
  | { mode: "range"; start: number; end: number };

export const EMPTY_SESSION: SessionState = {
  customers: [],
  items: [],
  matches: null,
  model: null,
  fetchedAt: null,
  chargedIds: [],
  ignoredIds: [],
  firmOverrides: {},
  txFirmOverrides: {},
};

type AnalysisProgress = Pick<SessionState, "model" | "lastBatches" | "lastItemsCount">;
interface AnalysisCheckpoint extends AnalysisProgress {
  loadId: string;
  analysisId: string;
  completed: ItemMatch[];
}

export async function loadSession(): Promise<SessionState> {
  const raw = await chrome.storage.local.get([SESSION_KEY, CHECKPOINT_KEY]);
  const session: SessionState = { ...EMPTY_SESSION, ...raw[SESSION_KEY] };
  const checkpoint = raw[CHECKPOINT_KEY] as AnalysisCheckpoint | null | undefined;
  if (!session.matches) return session;

  const activeCheckpoint = checkpoint?.loadId === session.loadId && checkpoint?.analysisId === session.analysisId
    ? checkpoint : null;
  const completed = new Map(activeCheckpoint?.completed.map(match => [match.transactionId, match]));
  const catalog = new Map([...session.customers].reverse().map(customer => [customer.acntEuId, customer.name]));
  const meaningfulItems = new Set(session.items.filter(item =>
    [item.keyword1, item.keyword2, item.msgContent].some(field => /\p{L}|\p{N}/u.test(field ?? "")),
  ).map(item => item.transactionId));
  const matches = session.matches.map(original => {
    if (!original) return original;
    const match = completed.get(original.transactionId) ?? original;
    const accountId = match.suggestedAccountEuId;
    // Convert only the previous validator's explicit model-proposal status.
    // Technical failures, conflicts and unknown/retired account IDs stay out.
    const oldModelProposal = match.reviewStatus === "incomplete" &&
      match.reasoning === "Model firma önerdi ancak katalog kanıtı yetersiz. Öneriyi inceleyin.";
    if (!accountId && match.reviewStatus === "unmatched" && !match.suggestionSource && meaningfulItems.has(match.transactionId) &&
        !session.txFirmOverrides[match.transactionId]) {
      return { ...match, reviewStatus: "incomplete" as const,
        reasoning: "Firma belirlenemedi. Codec için açık firma seçimi gerekiyor." };
    }
    if (!accountId || accountId === CODEC_ACCOUNT_EU_ID) return match;
    const name = catalog.get(accountId);
    if (oldModelProposal && name !== undefined) {
      return { ...match, reviewStatus: "suggested" as const, suggestionSource: "model" as const,
        suggestedAccountName: name, confidence: "low" as const,
        reasoning: "Firma model tarafından önerildi. Yerel katalog kanıtı yetersiz." };
    }
    if (match.suggestionSource && name === undefined) {
      return { ...match, reviewStatus: "incomplete" as const, suggestionSource: undefined,
        suggestedAccountEuId: null, suggestedAccountName: null, reasoning: "Önerilen firma güncel katalogda bulunamadı." };
    }
    return match;
  });
  return activeCheckpoint ? {
    ...session, model: activeCheckpoint.model, lastBatches: activeCheckpoint.lastBatches,
    lastItemsCount: activeCheckpoint.lastItemsCount, matches,
  } : { ...session, matches };
}

/** Save only in-flight annotations. The catalog, original records and
 * operator edits stay in the session and are written once at finalization.
 */
export async function checkpointAnalysis(base: SessionState, completed: ItemMatch[], progress: AnalysisProgress): Promise<void> {
  await sessionLock(async () => {
    const current = (await chrome.storage.local.get(ACTIVE_ANALYSIS_KEY))[ACTIVE_ANALYSIS_KEY];
    if (!base.analysisId || !base.loadId || current?.loadId !== base.loadId || current.analysisId !== base.analysisId) {
      throw new Error("Veri veya analiz değişti. İncelemeyi yeniden açın.");
    }
    await chrome.storage.local.set({
      [CHECKPOINT_KEY]: { ...progress, loadId: base.loadId, analysisId: base.analysisId, completed } satisfies AnalysisCheckpoint,
    });
  });
}

export async function saveSession(session: SessionState): Promise<void> {
  await sessionLock(async () => chrome.storage.local.set({
    [SESSION_KEY]: session, [CHECKPOINT_KEY]: null, [ACTIVE_ANALYSIS_KEY]: activeAnalysis(session),
  }));
}

function activeAnalysis(session: SessionState) {
  return session.analysisId && session.loadId ? { analysisId: session.analysisId, loadId: session.loadId } : null;
}

export async function sessionLock<T>(write: () => Promise<T>): Promise<T> {
  // Chrome extension pages share this origin lock across popup windows.
  return globalThis.navigator?.locks ? navigator.locks.request("3525-session", write) : write();
}

export async function updateSession(base: SessionState, changes: Partial<SessionState>): Promise<SessionState> {
  return sessionLock(async () => {
    const current = await loadSession();
    if (current.loadId !== base.loadId || current.fetchedAt !== base.fetchedAt ||
        current.analysisId !== base.analysisId) throw new Error("Veri veya analiz değişti. İncelemeyi yeniden açın.");
    for (const field of ["txFirmOverrides", "ignoredIds", "chargedIds"] as const) {
      if (field in changes && JSON.stringify(base[field]) !== JSON.stringify(current[field])) {
        throw new Error("İşlem başka bir görünümde değiştirildi. İncelemeyi yeniden açın.");
      }
    }
    const next = { ...current, ...changes };
    await chrome.storage.local.set({
      [SESSION_KEY]: next,
      ...("matches" in changes || "analysisId" in changes ? {
        [CHECKPOINT_KEY]: null,
        [ACTIVE_ANALYSIS_KEY]: "analysisId" in changes ? activeAnalysis(next) : null,
      } : {}),
    });
    return next;
  });
}

/** Publish one complete fetch. Preserve decisions only for the same source
 * and unchanged source records. Old group edits become explicit per-ID edits.
 */
export async function publishFetch(next: SessionState): Promise<SessionState> {
  return sessionLock(async () => {
    const previous = await loadSession();
    const values: Record<string, unknown> = {};
    if (!previous.source && previous.items.length) values["session.legacy.v1"] = previous;
    if (previous.source === next.source) {
      const oldItems = new Map(previous.items.map(i => [i.transactionId, i]));
      const oldMatches = new Map(previous.matches?.filter(Boolean).map(m => [m.transactionId, m]));
      const overrides: Record<number, Firm> = {};
      for (const item of next.items) {
        const id = item.transactionId;
        const old = oldItems.get(id);
        if (!old || old.id !== item.id || old.msgDate !== item.msgDate || old.keyword1 !== item.keyword1 ||
            old.keyword2 !== item.keyword2 || old.msgContent !== item.msgContent || old.phone !== item.phone) continue;
        const match = oldMatches.get(id);
        const override = previous.txFirmOverrides[id] ?? (match && previous.firmOverrides[match.keywordGroup]);
        if (override) overrides[id] = override;
      }
      const ids = new Set(next.items.map(i => i.transactionId));
      next = { ...next, chargedIds: previous.chargedIds.filter(id => ids.has(id)),
        ignoredIds: previous.ignoredIds.filter(id => ids.has(id)), txFirmOverrides: overrides };
    }
    await chrome.storage.local.set({ ...values, [SESSION_KEY]: next, [CHECKPOINT_KEY]: null, [ACTIVE_ANALYSIS_KEY]: null });
    return next;
  });
}

export async function clearSession(): Promise<void> {
  await sessionLock(() => chrome.storage.local.remove([SESSION_KEY, CHECKPOINT_KEY, ACTIVE_ANALYSIS_KEY]));
}

// A pending receipt survives popup closure and session replacement. Use separate
// namespaces because demo transaction IDs need not be unique in live data.
export interface PendingCharge {
  accountEuId: string;
  ids: number[];
  sentAt: string;
  confirmed: boolean;
  phase?: "queued" | "sending";
  loadId?: string;
  detail?: string;
}
export function receiptKey(demo: boolean): string {
  return demo ? "charge.pending.demo.v1" : "charge.pending.live.v1";
}
export async function pendingCharges(demo: boolean): Promise<PendingCharge[]> {
  const key = receiptKey(demo);
  return (await chrome.storage.local.get(key))[key] ?? [];
}

export async function notePendingCharge(demo: boolean, receipt: PendingCharge, detail: string): Promise<void> {
  await sessionLock(async () => {
    const receipts = await pendingCharges(demo);
    const entry = receipts.find(r => r.sentAt === receipt.sentAt && r.accountEuId === receipt.accountEuId);
    if (!entry) return;
    await chrome.storage.local.set({
      [receiptKey(demo)]: receipts.map(r => r === entry ? { ...r, detail } : r),
    });
  });
}

/** Claim a manually queued request before its only POST. */
export async function startPendingCharge(
  demo: boolean, receipt: PendingCharge, base: SessionState, operatorSessionId: string,
  verify: (current: SessionState) => void,
): Promise<void> {
  await sessionLock(async () => {
    const key = receiptKey(demo);
    const [current, settings, receipts] = await Promise.all([
      loadSession(), loadSettings(), pendingCharges(demo),
    ]);
    if (current.loadId !== base.loadId || current.analysisId !== base.analysisId ||
        current.source !== base.source || settings.demoMode !== demo || settings.sessionId !== operatorSessionId) {
      throw new Error("Oturum değişti. Kuyruktaki istek gönderilmedi.");
    }
    const entry = receipts.find(r => r.sentAt === receipt.sentAt && r.accountEuId === receipt.accountEuId);
    if (entry?.phase !== "queued") throw new Error("Kuyruk kaydı değişti. İstek gönderilmedi.");
    if (entry.loadId && entry.loadId !== current.loadId) {
      throw new Error("Bu istek önceki veri yüklemesine ait. Kuyruktan çıkarıp güncel listeden yeniden seçin.");
    }
    verify(current);
    await chrome.storage.local.set({ [key]: receipts.map(r => r === entry ? { ...r, phase: "sending", detail: undefined } : r) });
  });
}

/** Resolve just one durable receipt. Use the latest stored session so
 * simultaneous successful responses cannot replace one another's IDs.
 */
export async function settlePendingCharge(
  demo: boolean, receipt: PendingCharge, loadId: string | undefined,
  outcome: "rejected" | "confirmed" | "success",
): Promise<void> {
  await sessionLock(async () => {
    const key = receiptKey(demo);
    const receipts = await pendingCharges(demo);
    const entry = receipts.find(r => r.sentAt === receipt.sentAt && r.accountEuId === receipt.accountEuId);
    if (!entry) throw new Error("Gönderim kaydı bulunamadı.");
    const remaining = receipts.filter(r => r !== entry);
    if (outcome === "rejected") {
      await chrome.storage.local.set({ [key]: remaining });
      return;
    }
    await chrome.storage.local.set({ [key]: receipts.map(r => r === entry ? { ...r, confirmed: true } : r) });
    if (outcome === "confirmed") return;

    const raw = await chrome.storage.local.get(SESSION_KEY);
    const current = raw[SESSION_KEY] as SessionState | undefined;
    if (!current || current.loadId !== loadId || current.source !== (demo ? "demo" : "live")) {
      throw new Error("Sunucu onayladı. Oturum değişti, kayıt uzlaştırılmalı.");
    }
    const chargedIds = [...new Set([...current.chargedIds, ...entry.ids])];
    await chrome.storage.local.set({ [SESSION_KEY]: { ...current, chargedIds }, [key]: remaining });
  });
}

/** Complete local bookkeeping after the operator verified the server outcome.
 * One storage write publishes the receipt removal, audit and session together.
 * The caller holds the manual charge lock. No network operation occurs here.
 */
export async function reconcileReceipt(demo: boolean, receipt: PendingCharge, succeeded: boolean): Promise<SessionState> {
  return sessionLock(async () => {
    const [current, settings, receipts, audit] = await Promise.all([
      loadSession(), loadSettings(), pendingCharges(demo), loadAudit(),
    ]);
    if (settings.demoMode !== demo || current.source !== (demo ? "demo" : "live")) throw new Error("Veri kaynağı değişti.");
    const entry = receipts.find(r => r.sentAt === receipt.sentAt && r.accountEuId === receipt.accountEuId);
    if (!entry || entry.phase === "queued" || (entry.confirmed && !succeeded)) throw new Error("Gönderim kaydı değişti.");
    const next = succeeded ? { ...current, chargedIds: [...new Set([...current.chargedIds, ...entry.ids])] } : current;
    const record: ChargeRecord = {
      transactionId: entry.ids[0], transactionIds: entry.ids, accountEuId: entry.accountEuId,
      accountName: current.customers.find(c => c.acntEuId === entry.accountEuId)?.name ?? null,
      status: succeeded ? "success" : "error", resultCode: null,
      resultDetails: succeeded ? "Yerel uzlaştırma: ücretlendirme teyit edildi." : "Yerel uzlaştırma: ücretlendirilmediği teyit edildi.",
      sentAt: new Date().toISOString(),
    };
    await chrome.storage.local.set({
      [SESSION_KEY]: next, [AUDIT_KEY]: [...audit, record].slice(-5000),
      [receiptKey(demo)]: receipts.filter(r => r !== entry),
    });
    return next;
  });
}

// --- Audit log -------------------------------------------------------------

export async function appendAudit(rec: ChargeRecord): Promise<void> {
  await sessionLock(async () => {
    const list = await loadAudit();
    await chrome.storage.local.set({ [AUDIT_KEY]: [...list, rec].slice(-5000) });
  });
}

export async function loadAudit(): Promise<ChargeRecord[]> {
  const raw = await chrome.storage.local.get(AUDIT_KEY);
  return raw[AUDIT_KEY] ?? [];
}

export async function clearAudit(): Promise<void> {
  await sessionLock(() => chrome.storage.local.remove(AUDIT_KEY));
}

// --- Keyword overrides ------------------------------------------------------

/**
 * Load the operator's keyword → firm override rules.
 *
 * Tries `overrides.v2` first (envelope `{ version: 2, rules }`). If
 * missing, falls back to `overrides.v1` (bare `KeywordOverride[]`) and
 * returns those values verbatim — the on-disk shape never changed for
 * the rules themselves, only the wrapping. The next `saveOverrides`
 * call will promote the data to v2.
 *
 * Returned list is always `KeywordOverride[]` regardless of which key
 * was read; callers never need to know about the envelope.
 */
export async function loadOverrides(): Promise<KeywordOverride[]> {
  const raw = await chrome.storage.local.get([OVERRIDES_KEY_V2, OVERRIDES_KEY_V1]);
  const v2 = raw[OVERRIDES_KEY_V2] as
    | { version?: number; rules?: unknown }
    | undefined;
  if (v2 && Array.isArray(v2.rules)) {
    return v2.rules as KeywordOverride[];
  }
  const v1 = raw[OVERRIDES_KEY_V1];
  return Array.isArray(v1) ? (v1 as KeywordOverride[]) : [];
}

/**
 * Persist the operator's keyword → firm override rules under the
 * current schema (`overrides.v2`, envelope `{ version: 2, rules }`).
 * The legacy `overrides.v1` key is not touched — it remains in storage
 * as orphan until Chrome's storage quota reclaim removes it.
 */
export async function saveOverrides(list: KeywordOverride[]): Promise<void> {
  await chrome.storage.local.set({
    [OVERRIDES_KEY_V2]: { version: 2, rules: list },
  });
}

// --- Cross-component storage subscriptions ---------------------------------

/**
 * Subscribe to changes on a single `chrome.storage.local` key.
 *
 * The override rules list can be mutated from several UI surfaces
 * (OverrideEditor in /fetch, FirmOverrideMini in /review, the new
 * per-tx popover in /review). Without a shared listener, a rule added
 * in /review would not show up in StepAnalyze until the operator
 * navigated away and back. Wrapping `chrome.storage.onChanged` here
 * gives every consumer a single, consistent hook to re-read after any
 * write, regardless of which surface performed it.
 *
 * `cb` receives the new value typed as `T`, or `undefined` when the
 * key was removed. The listener filters to `area === "local"` so it
 * does not collide with `chrome.storage.sync` / `chrome.storage.session`
 * if a future feature introduces them.
 *
 * Returns an unsubscribe function — callers should invoke it from a
 * `useEffect` cleanup to avoid stale listeners on hot-reload.
 */
export function subscribeStorageKey<T>(
  key: string,
  cb: (newValue: T | undefined) => void,
): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: chrome.storage.AreaName,
  ) => {
    if (area !== "local") return;
    const ch = changes[key];
    if (!ch) return;
    cb(ch.newValue as T | undefined);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// Re-export the v2 key so consumers (and `subscribeStorageKey` callers)
// subscribe to the same key the writer targets.
export { OVERRIDES_KEY_V2 };

// Re-export so consumers can import the type alongside the loader.
type Customer = import("../types.js").Customer;
type Item = import("../types.js").UnmatchedItem;