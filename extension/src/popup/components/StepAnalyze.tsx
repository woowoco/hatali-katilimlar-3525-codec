import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import {
  Sparkles,
  AlertTriangle,
  Cpu,
  ListChecks,
  Loader2,
  X,
  Wifi,
  Filter,
  Layers,
} from "lucide-react";
import { coverAnalysis, planHybrid, categorize, type CategorizeProgressInfo, applySubset, selectNewBatchMatches } from "../../lib/ai.js";
import {
  clusterByFingerprint,
  expandClusterMatches,
} from "../../lib/clustering.js";
import {
  updateSession,
  checkpointAnalysis,
  loadOverrides,
  subscribeStorageKey,
  OVERRIDES_KEY_V2,
  type SessionState,
  type ItemSubset,
} from "../../lib/store.js";
import type { CategorizeBatchSummary, ItemMatch, KeywordOverride, UnmatchedItem } from "../../types.js";
import type { RouteCtx } from "../App.js";
import { useToast } from "./Toast.js";

/** Re-render every `tickMs` so the per-batch elapsed time keeps ticking. */
function useTick(intervalMs = 1000): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setN((x) => x + 1), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return n;
}

function fmtElapsed(secs: number): string {
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}d ${s}s`;
}

export function StepAnalyze() {
  const ctx = useOutletContext<RouteCtx>();
  const { settings, session, setSession } = ctx;
  const navigate = useNavigate();
  const toast = useToast();
  // Re-render every second so elapsed times stay fresh while running.
  useTick(1000);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<CategorizeProgressInfo | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [batchStartedAt, setBatchStartedAt] = useState<number | null>(null);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const [stallWarning, setStallWarning] = useState(false);

  // Running accumulator for incremental persistence. Each batch-done
  // appends its (expanded) matches here, and a debounced saveSession
  // writes the partial result so a mid-run timeout/error never wipes
  // out already-classified records. See `docs/SAFETY-CONTRACT.md` §3.
  const runningMatchesRef = useRef<ItemMatch[]>([]);
  // Track which batch indices we've already appended to the accumulator.
  // The progress callback fires on EVERY SSE event (batch-start,
  // batch-done, batch-timeout, …), not just batch-done — so without this
  // set we'd re-append `info.finishedBatches[length-1]` once per event
  // and the same batch's matches would land in `runningMatchesRef` many
  // times (production saw #13083146 fourteen times in one row from a
  // single batch). Set is keyed by batchIndex — completion order can
  // differ from submission order with parallel workers, so a "last
  // index" guard would miss out-of-order appends.
  const appendedBatchIndicesRef = useRef<Set<number>>(new Set());
  const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Local subset editor state. `subset` is the persisted preference
  // (session.subset), `draft` is what the user is currently typing.
  const subset: ItemSubset = session.subset ?? { mode: "all" };
  const [draftMode, setDraftMode] = useState<ItemSubset["mode"]>(subset.mode);
  const [draftN, setDraftN] = useState<string>(
    subset.mode === "head" || subset.mode === "tail" ? String(subset.count) : "600",
  );
  const [draftStart, setDraftStart] = useState<string>(
    subset.mode === "range" ? String(subset.start) : "0",
  );
  const [draftEnd, setDraftEnd] = useState<string>(
    subset.mode === "range" ? String(subset.end) : "600",
  );

  const abortRef = useRef<AbortController | null>(null);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; abortRef.current?.abort(); };
  }, []);

  const cancel = () => {
    abortRef.current?.abort();
  };

  /** Build an ItemSubset from the current draft inputs. */
  const buildSubset = (): ItemSubset => {
    if (draftMode === "all") return { mode: "all" };
    if (draftMode === "head" || draftMode === "tail") {
      const n = Math.max(1, Math.floor(Number(draftN) || 0));
      return { mode: draftMode, count: n };
    }
    // range
    const a = Math.max(0, Math.floor(Number(draftStart) || 0));
    const b = Math.max(a + 1, Math.floor(Number(draftEnd) || 0));
    return { mode: "range", start: a, end: b };
  };

  // Load operator overrides + react to changes from any surface
  // (OverrideEditor in /fetch, AddRuleInlinePopover in /review, JSON
  // import in /settings). The previous version reloaded only when
  // `session.customers.length` changed, which silently dropped edits
  // made while the analyze screen was already open.
  const [overrides, setOverrides] = useState<KeywordOverride[]>([]);
  useEffect(() => {
    let cancelled = false;
    loadOverrides().then((list) => {
      if (!cancelled) setOverrides(list);
    });
    const off = subscribeStorageKey<unknown>(OVERRIDES_KEY_V2, (next) => {
      if (cancelled) return;
      // V2 envelope shape: { version: 2, rules: [...] }. Unwrap defensively
      // so a v1 legacy write (bare array) doesn't crash the screen.
      if (next && typeof next === "object" && "rules" in next) {
        setOverrides((next as { rules: KeywordOverride[] }).rules);
      } else if (Array.isArray(next)) {
        setOverrides(next as KeywordOverride[]);
      }
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  /** Override rules that actually have a keyword list (skip empty rows). */
  const activeOverrides = useMemo(
    () =>
      overrides.filter(
        (o) => o.keywords.length > 0 && o.accountName.trim(),
      ),
    [overrides],
  );

  const [modelBudget, setModelBudget] = useState(0);
  const run = async (mode: "model" | "local" | "hybrid" | "retry" = "model") => {
    if (abortRef.current) return;
    const localFirst = mode === "hybrid" || mode === "retry";
    setError(null);
    setBusy(true);
    setStartedAt(Date.now());
    setBatchStartedAt(Date.now());
    setLastEventAt(Date.now());
    setStallWarning(false);
    setProgress({
      batchesTotal: null,
      accumulatedMatches: 0,
      batchSummaries: {},
      finishedBatches: [],
      timedOutBatches: [],
      currentTimeoutMs: 90_000,
      consecutiveTimeouts: 0,
    });

    let latestProgress: CategorizeProgressInfo | undefined;
    const batchStats = () => Object.values(latestProgress?.batchSummaries ?? {})
      .map(({ matchesList: _matches, ...summary }) => summary)
      .sort((a, b) => a.i - b.i);
    const controller = new AbortController();
    let runSession: SessionState | undefined;
    let expired = false;
    const deadline = mode === "local" || modelBudget === 0 ? undefined
      : window.setTimeout(() => { expired = true; controller.abort(); }, modelBudget * 1000);
    abortRef.current = controller;

    // Hoisted so the catch-block partial-recovery path can reference
    // the size when persisting the salvaged matches. Throwing inside
    // the try block (empty subset, cluster guard, etc.) short-circuits
    // before this assignment, but the catch branch only fires after
    // the cluster guard ran, so by then itemsToSend is defined.
    let itemsToSend: UnmatchedItem[] = [];
    let retained: ItemMatch[] = [];
    let localFallback = new Map<number, ItemMatch>();
    const validated = (matches: ItemMatch[]) => matches.filter(m => m &&
      (settings.demoMode || ["suggested", "unmatched", "conflict", "incomplete"].includes(m.reviewStatus ?? "")),
    );
    const mergeLocalFallback = (matches: ItemMatch[]) => {
      const results = new Map(localFallback);
      for (const match of validated(matches)) {
        if (match.reviewStatus !== "incomplete" || !results.has(match.transactionId)) {
          results.set(match.transactionId, match);
        }
      }
      return [...results.values()];
    };
    const complete = (matches: ItemMatch[]) => retained.concat(coverAnalysis(itemsToSend, mergeLocalFallback(matches)));
    runningMatchesRef.current = [];

    try {
      // Apply the user's subset choice right before sending. Persist
      // the draft so re-opens remember the selection.
      const chosen = buildSubset();
      if (!session.loadId || session.source !== (settings.demoMode ? "demo" : "live")) {
        throw new Error("Bu modda analize başlamak için verileri yeniden çekin.");
      }
      itemsToSend = applySubset(session.items, chosen);
      if (mode === "retry") {
        const retryIds = new Set((session.matches ?? []).filter(m => m && (m.reviewStatus === "incomplete" || m.reviewStatus === "conflict") &&
          !session.txFirmOverrides[m.transactionId]).map(m => m.transactionId));
        itemsToSend = itemsToSend.filter(i => retryIds.has(i.transactionId));
        const selectedIds = new Set(itemsToSend.map(i => i.transactionId));
        retained = (session.matches ?? []).filter(m => m && !selectedIds.has(m.transactionId));
      }
      if (itemsToSend.length === 0) {
        throw new Error("Subset boş — aralığı kontrol et (örn. 'İlk 600')");
      }

      const pinned = { ...session.txFirmOverrides };
      for (const match of session.matches ?? []) {
        if (!match || !match.suggestedAccountEuId) continue;
        const groupEdit = session.firmOverrides[match.keywordGroup];
        if (groupEdit && !pinned[match.transactionId]) pinned[match.transactionId] = groupEdit;
      }
      runSession = await updateSession(session, {
        txFirmOverrides: pinned, firmOverrides: {},
        subset: chosen, analysisId: crypto.randomUUID(),
        matches: complete([]), lastBatches: [], lastItemsCount: itemsToSend.length + retained.length,
      });
      setSession(runSession);
      // Only the deterministic local pass may share exact duplicates.
      const clusteringOn = mode === "local" || localFirst;
      let llmItems: UnmatchedItem[];
      let expand: (matches: ItemMatch[]) => ItemMatch[];

      if (clusteringOn) {
        const { representatives, clusterMap } = clusterByFingerprint(itemsToSend);
        llmItems = representatives;

        expand = (matches) => expandClusterMatches(matches, clusterMap);
      } else {
        llmItems = itemsToSend;
        expand = (matches) => matches;
      }

      // Incremental persistence: every batch-done appends its expanded
      // matches to `runningMatchesRef` and triggers a debounced
      // saveSession. If categorize() later throws mid-run, the partial
      // matches are already in chrome.storage.local and the operator
      // can navigate to /review without losing anything.
      runningMatchesRef.current = [];
      appendedBatchIndicesRef.current = new Set();
      if (saveDebounceRef.current) {
        clearTimeout(saveDebounceRef.current);
        saveDebounceRef.current = null;
      }
      const savePartial = async () => {
        if (saveDebounceRef.current) {
          clearTimeout(saveDebounceRef.current);
          saveDebounceRef.current = null;
        }
        try {
          await checkpointAnalysis(runSession!, retained.concat(mergeLocalFallback(runningMatchesRef.current)), {
            model: mode === "local" ? "yerel" : settings.model,
            lastBatches: batchStats(),
            lastItemsCount: itemsToSend.length + retained.length,
          });
        } catch (err) {
          console.error("[analyze] checkpoint failed:", err);
        }
      };
      const debouncedSave = () => {
        if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
        saveDebounceRef.current = setTimeout(() => {
          savePartial().catch(console.error);
        }, 250);
      };

      const rules = await loadOverrides();
      if (localFirst) {
        const local = await categorize(settings.proxyUrl, settings.model, llmItems, session.customers, rules,
          undefined, { signal: controller.signal, demoMode: settings.demoMode, localOnly: true });
        const localMatches = validated(expand(local.matches.filter(Boolean)));
        const protectedIds = new Set([...Object.keys(pinned).map(Number), ...session.chargedIds, ...session.ignoredIds]);
        const plan = planHybrid(itemsToSend, localMatches, protectedIds);
        const localCheckpoint = retained.concat(plan.initial);
        retained = retained.concat(plan.retained);
        await checkpointAnalysis(runSession, localCheckpoint, {
          model: "yerel + " + settings.model, lastBatches: [], lastItemsCount: localCheckpoint.length,
        });
        itemsToSend = plan.remaining;
        const queuedIds = new Set(itemsToSend.map(item => item.transactionId));
        localFallback = new Map(plan.initial.filter(match => match.reviewStatus === "conflict" && queuedIds.has(match.transactionId))
          .map(match => [match.transactionId, match]));
        llmItems = itemsToSend;
        expand = matches => matches;
        if (!llmItems.length) {
          setSession(await updateSession(runSession, { matches: localCheckpoint, model: mode === "retry" ? session.model : "yerel", lastBatches: [], lastItemsCount: localCheckpoint.length }));
          toast.push(plan.initial.length + " kayıt yerelde işlendi.", "success");
          if (mounted.current) navigate("/review");
          return;
        }
        toast.push(plan.retained.length + " kayıt yerelde ayrıldı. Modele " + llmItems.length + " ayrı kayıt gönderiliyor.", "info");
      }

      const result = await categorize(
        settings.proxyUrl,
        settings.model,
        llmItems,
        session.customers,
        rules,
        (info) => {
          latestProgress = info;
          setProgress(info);
          setLastEventAt(Date.now());
          setStallWarning(false);
          // Reset the batch timer every time a new batch starts.
          if (
            info.batchIndex !== undefined &&
            info.batchIndex !== progress?.batchIndex
          ) {
            setBatchStartedAt(Date.now());
          }
          // The proxy's batch-done now ships the FULL matches array
          // (was just a count). Append expanded matches to the running
          // accumulator and trigger a debounced save so a mid-run
          // timeout/error doesn't wipe out already-classified records.
          //
          // Walk every index in `finishedBatches` via the dedup helper
          // — the callback fires multiple times per batch (once per SSE
          // event after the batch-done) so a "last index" pick would
          // re-append the same batch on every subsequent event.
          const { matches: newMatches, newIndices } = selectNewBatchMatches(
            info,
            appendedBatchIndicesRef.current,
          );
          if (newIndices.length > 0) {
            const expanded = expand(newMatches);
            runningMatchesRef.current =
              runningMatchesRef.current.concat(expanded);
            for (const idx of newIndices) {
              appendedBatchIndicesRef.current.add(idx);
            }
            debouncedSave();
          }
        },
        {
          signal: controller.signal,
          demoMode: settings.demoMode,
          reasoningEffort: settings.modelReasoningEffort,
          localOnly: mode === "local",
          detailedReview: mode !== "local",
        },
      );

      const finalMatches = complete(expand(result.matches.filter(Boolean)));

      const batchList = batchStats();
      // The streaming accumulator may have drifted from the canonical
      // finalMatches if the proxy re-emitted a batch via repair. Sync
      // the ref to the authoritative result and flush the pending save.
      runningMatchesRef.current = finalMatches;
      if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
      const next = await updateSession(runSession, {
        matches: finalMatches,
        model: localFirst ? "yerel + " + result.model : result.model,
        lastBatches: batchList,
        lastItemsCount: itemsToSend.length + retained.length,
      });
      setSession(next);
      if (saveDebounceRef.current) {
        clearTimeout(saveDebounceRef.current);
        saveDebounceRef.current = null;
      }
      if (result.partial) {
        // Partial recovery: the run didn't reach `done`, but the proxy
        // salvaged whatever batches completed. We still navigate to
        // /review so the operator can act on the matches we have; the
        // failedBatches list surfaces what they didn't get.
        const failed = result.failedBatches?.length ?? 0;
        toast.push(
          `Kısmi sonuç: ${finalMatches.length} eşleşme alındı${
            failed > 0 ? `, ${failed} batch başarısız oldu` : ""
          }. Devam edebilirsin.`,
          "info",
        );
      } else {
        toast.push(
          `${finalMatches.length} işlem incelendi (${result.batches} batch${
            mode === "local" ? " · yerel inceleme" : " · ayrıntılı model incelemesi"
          })`,
          "success",
        );
      }
      if (mounted.current) navigate("/review");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const aborted =
        (err as { name?: string })?.name === "AbortError" ||
        msg.toLowerCase().includes("aborted");

      // Partial-recovery: even on error/timeout/abort, if the per-batch
      // accumulator has matches we MUST flush them to disk and navigate
      // to /review. The previous behaviour swallowed all of batch N's
      // work when categorize() threw at t=180s on a legitimate run —
      // the user saw "all 16 batches green" in the live UI but never
      // reached the review screen. This path is the safety net that
      // catches every reason categorize() can throw.
      const partialMatches = runningMatchesRef.current;
      if (itemsToSend.length > 0 && runSession) {
        // Cancel any pending debounced save — we're about to write the
        // canonical state directly, no point letting the timer race us.
        if (saveDebounceRef.current) {
          clearTimeout(saveDebounceRef.current);
          saveDebounceRef.current = null;
        }
        const batchList = batchStats();
        const changes = {
          matches: complete(partialMatches),
          model: mode === "local" ? "yerel" : settings.model,
          lastBatches: batchList,
          lastItemsCount: itemsToSend.length + retained.length,
        };
        try {
          setSession(await updateSession(runSession, changes));
        } catch (saveErr) {
          setError(String(saveErr));
          return;
        }
        if (expired) {
          toast.push(modelBudget + " saniyelik süre doldu. Tamamlanan sonuçlar korundu.", "info");
        } else if (aborted) {
          toast.push(
            `İptal edildi ama ${partialMatches.length} eşleşme kurtarıldı.`,
            "info",
          );
        } else {
          toast.push(
            `Hata: ${msg} — ama ${partialMatches.length} eşleşme kurtarıldı.`,
            "info",
          );
        }
        // Show the underlying error in the error pane so the operator
        // knows WHY the run didn't complete — but DON'T keep them
        // trapped on the analyze screen with no data.
        if (!aborted) setError(msg);
        // Reset running accumulator so a re-run starts clean.
        runningMatchesRef.current = [];
        if (mounted.current) navigate("/review");
        return;
      }

      // No matches salvaged: this is a true before-first-batch failure
      // (network refused, no batches even started, etc.). Stay on the
      // analyze screen and surface the error normally.
      if (aborted) {
        toast.push("AI çalıştırma iptal edildi", "info");
        setError(null);
      } else {
        setError(msg);
        toast.push(`AI çalıştırma başarısız: ${msg}`, "error");
      }
    } finally {
      window.clearTimeout(deadline);
      setBusy(false);
      setStartedAt(null);
      setBatchStartedAt(null);
      abortRef.current = null;
    }
  };

  // Detect an in-progress stall: > 120s since last event. Lower than
  // the AI client's stallTimeoutMs (180s) so the warning surfaces
  // before the request actually errors out.
  useEffect(() => {
    if (!busy || !lastEventAt) return;
    const check = () => {
      if (Date.now() - lastEventAt > 120_000) setStallWarning(true);
    };
    const id = window.setInterval(check, 5_000);
    return () => window.clearInterval(id);
  }, [busy, lastEventAt]);

  // Live preview: how many items would the current draft send?
  const previewCount = useMemo(() => {
    if (busy) return 0;
    if (draftMode === "all") return session.items.length;
    if (draftMode === "head" || draftMode === "tail") {
      const n = Math.max(1, Math.floor(Number(draftN) || 0));
      return Math.min(n, session.items.length);
    }
    const a = Math.max(0, Math.floor(Number(draftStart) || 0));
    const b = Math.max(a + 1, Math.floor(Number(draftEnd) || 0));
    return Math.max(0, Math.min(b, session.items.length) - Math.min(a, session.items.length));
  }, [busy, draftMode, draftN, draftStart, draftEnd, session.items.length]);

  const subsetItems = useMemo(() => {
    if (busy) return [];
    return applySubset(session.items, buildSubset());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, session.items, draftMode, draftN, draftStart, draftEnd]);

  const progressLabel = progress
    ? progress.batchesTotal
      ? `Batch ${(progress.batchIndex ?? 0) + 1}/${progress.batchesTotal}`
      : "AI proxy'ye bağlanılıyor…"
    : "";

  const elapsedSec = startedAt
    ? Math.floor((Date.now() - startedAt) / 1000)
    : 0;
  const batchElapsedSec = batchStartedAt
    ? Math.floor((Date.now() - batchStartedAt) / 1000)
    : 0;
  const fillPct =
    progress?.batchesTotal && progress.batchesTotal > 0
      ? Math.min(
          100,
          Math.round(
            (((progress.batchIndex ?? -1) + 1) / progress.batchesTotal) * 100,
          ),
        )
      : 4;

  // What to render in the breakdown list: live progress while running,
  // otherwise the persisted lastBatches.
  const liveRows: CategorizeBatchSummary[] = progress
    ? Object.values(progress.batchSummaries).sort((a, b) => a.i - b.i)
    : (session.lastBatches ?? []);

  const totalBatches =
    progress?.batchesTotal ??
    (session.lastBatches && session.lastBatches.length > 0
      ? session.lastBatches.length
      : null);
  const runningBatch = progress?.batchIndex;

  return (
    <div className="section">
      <h2>AI ile Eşleştir</h2>

      <div className="summary">
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div className="num">{session.items.length.toLocaleString("tr-TR")}</div>
            <div className="lbl">kayıt</div>
          </div>
          <div>
            <div className="num">{session.customers.length.toLocaleString("tr-TR")}</div>
            <div className="lbl">firma</div>
          </div>
          <div>
            <div className="num" style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <Cpu size={14} />
            </div>
            <div className="lbl">{settings.model}</div>
          </div>
        </div>
      </div>

      {error && (
        <div className="errors" style={{ marginTop: 0, marginBottom: 10 }}>
          <div className="err">
            <AlertTriangle size={11} style={{ verticalAlign: "middle" }} /> {error}
          </div>
        </div>
      )}

      {busy && progress && (
        <div className="progress">
          <div className="progress-bar">
            <div
              className="fill"
              style={{
                width: `${fillPct}%`,
                background:
                  fillPct < 100 ? "var(--accent)" : "var(--success)",
              }}
            />
          </div>
          <div className="progress-info">
            <span>{progressLabel}</span>
            <span>
              {progress.accumulatedMatches.toLocaleString("tr-TR")} eşleşti
              {elapsedSec > 0 && ` · ${fmtElapsed(elapsedSec)}`}
            </span>
          </div>
        </div>
      )}

      {busy && (
        <div className="batch-running">
          <div className="batch-running__row">
            <Loader2 size={14} className="spin" />
            <span>
              {progress?.batchesTotal
                ? `Batch ${(progress.batchIndex ?? -1) + 2}/${progress.batchesTotal}`
                : "AI proxy'ye bağlanılıyor…"}
              {progress?.currentBatchSize
                ? ` · ${progress.currentBatchSize} kayıt işleniyor`
                : ""}
              {batchStartedAt && ` · ${fmtElapsed(batchElapsedSec)} geçti`}
            </span>
          </div>
          {stallWarning && (
            <div className="batch-running__warn">
              <Wifi size={12} />
              <span>
                60 saniyedir proxy'den veri gelmiyor. MiniMax API yavaş veya
                takılı olabilir; istersen iptal edebilirsin.
              </span>
            </div>
          )}
          <button
            className="batch-running__cancel"
            onClick={cancel}
            title="Kategorizasyonu iptal et (henüz gönderilmemiş batch'ler atlanır)"
          >
            <X size={11} /> İptal
          </button>
        </div>
      )}

      <div className="muted" style={{ marginTop: 10, fontSize: 11, marginBottom: 8 }}>
        <Sparkles size={11} style={{ verticalAlign: "middle" }} /> AI her kayıt için{" "}
        <em>okumayacağı</em> sadece <strong>öneri</strong> üretir. Hiçbir otomatik
        ücretlendirme yapmaz — sonraki adımda sen her satırı kendin tetiklersin.
      </div>

      {!busy && session.items.length > 0 && (
        <div className="subset-picker">
          <div className="subset-picker__head">
            <Filter size={11} style={{ verticalAlign: "middle" }} />
            <span>Hangi kayıtlar işlensin?</span>
          </div>
          <div className="subset-picker__radios">
            <label>
              <input
                type="radio"
                name="subset-mode"
                checked={draftMode === "all"}
                onChange={() => setDraftMode("all")}
              />
              <span>Hepsi ({session.items.length.toLocaleString("tr-TR")})</span>
            </label>
            <label>
              <input
                type="radio"
                name="subset-mode"
                checked={draftMode === "head"}
                onChange={() => setDraftMode("head")}
              />
              <span>İlk</span>
              <input
                type="number"
                min={1}
                max={session.items.length}
                value={draftN}
                onChange={(e) => setDraftN(e.target.value)}
                disabled={draftMode !== "head"}
                style={{ width: 80 }}
              />
              <span>kayıt</span>
            </label>
            <label>
              <input
                type="radio"
                name="subset-mode"
                checked={draftMode === "tail"}
                onChange={() => setDraftMode("tail")}
              />
              <span>Son</span>
              <input
                type="number"
                min={1}
                max={session.items.length}
                value={draftN}
                onChange={(e) => setDraftN(e.target.value)}
                disabled={draftMode !== "tail"}
                style={{ width: 80 }}
              />
              <span>kayıt</span>
            </label>
            <label>
              <input
                type="radio"
                name="subset-mode"
                checked={draftMode === "range"}
                onChange={() => setDraftMode("range")}
              />
              <span>Aralık [</span>
              <input
                type="number"
                min={0}
                max={session.items.length}
                value={draftStart}
                onChange={(e) => setDraftStart(e.target.value)}
                disabled={draftMode !== "range"}
                style={{ width: 70 }}
              />
              <span>,</span>
              <input
                type="number"
                min={0}
                max={session.items.length}
                value={draftEnd}
                onChange={(e) => setDraftEnd(e.target.value)}
                disabled={draftMode !== "range"}
                style={{ width: 70 }}
              />
              <span>)</span>
            </label>
          </div>
          <div className="subset-picker__preview">
            <div>
              <strong>Seçili:</strong>{" "}
              <strong>{previewCount.toLocaleString("tr-TR")}</strong> kayıt
            </div>
            <p className="muted">Model her kaydın iki anahtar kelimesini ve mesajını ayrı ayrı inceler.</p>
          </div>
        </div>
      )}

      {!busy && previewCount > 0 && (
        <PreviewTable title="Seçili kayıtlar" items={subsetItems} />
      )}

      {!busy && activeOverrides.length > 0 && (
        <div className="override-summary">
          <strong>{activeOverrides.length}</strong> override kuralı
          yüklü. Çakışmalar manuel incelemeye ayrılır.
          <ul>
            {activeOverrides.slice(0, 5).map((o) => (
              <li key={o.id}>
                <code>{o.accountName}</code> ←{" "}
                <span className="override-summary__kw">
                  {o.keywords.slice(0, 4).join(", ")}
                  {o.keywords.length > 4 ? ` …+${o.keywords.length - 4}` : ""}
                </span>
                {!o.acntEuId && (
                  <span className="override-summary__warn">
                    (firm listede yok)
                  </span>
                )}
              </li>
            ))}
            {activeOverrides.length > 5 && (
              <li className="override-summary__more">
                …ve {activeOverrides.length - 5} kural daha
              </li>
            )}
          </ul>
        </div>
      )}

      <div className="row">
        <button
          className="primary"
          onClick={() => void run()}
          disabled={busy || session.items.length === 0}
        >
          <Sparkles size={12} />
          {session.matches ? "Modelle yeniden incele" : "Modelle incele"}
        </button>
      </div>

      <div className="row">
        <button disabled={busy || !session.items.length} onClick={() => void run("local")}>Hızlı yerel inceleme</button>
        <button disabled={busy || !session.items.length} onClick={() => void run("hybrid")}>Yerel + yapay zekâ</button>
        <label>Ekranda bekleme sınırı <select value={modelBudget} disabled={busy} onChange={event => setModelBudget(Number(event.target.value))}>
          <option value={0}>Otomatik durdurma yok</option><option value={180}>3 dakika</option><option value={600}>10 dakika</option>
        </select></label>
        {session.matches?.some(m => m?.reviewStatus === "incomplete" || m?.reviewStatus === "conflict") &&
          <button disabled={busy} onClick={() => void run("retry")}>Eksikleri tamamla</button>}
      </div>
      {liveRows.length > 0 && (
        <div className="batch-list">
          <div className="batch-list__head">
            <span>
              <ListChecks size={11} style={{ verticalAlign: "middle" }} />{" "}
              Batch breakdown
            </span>
            <span>
              {liveRows.length}
              {totalBatches ? `/${totalBatches}` : ""} batch ·{" "}
              {liveRows.reduce((s, b) => s + b.matches, 0)} eşleşme
              {session.lastItemsCount
                ? ` · ${session.lastItemsCount} kayıt`
                : ""}
            </span>
          </div>
          <div className="batch-list__rows">
            {liveRows.map((b) => {
              const pct =
                b.size > 0
                  ? Math.min(100, Math.round((b.matches / b.size) * 100))
                  : 0;
              const isRunning =
                busy &&
                runningBatch !== undefined &&
                b.i === runningBatch &&
                !progress?.finishedBatches.includes(b.i);
              const isPending =
                busy &&
                runningBatch !== undefined &&
                b.i > runningBatch;
              return (
                <div
                  key={b.i}
                  className={`batch-list__row${isRunning ? " batch-list__row--running" : ""}${isPending ? " batch-list__row--pending" : ""}`}
                >
                  <span className="batch-list__idx">#{b.i + 1}</span>
                  <div className="batch-list__bar">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <span className="batch-list__pct">{pct}%</span>
                  <span className="batch-list__matches">
                    {b.matches}/{b.size}
                  </span>
                  <span className="batch-list__pct">
                    {b.accumulated.toLocaleString("tr-TR")}↗
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {session.matches && !busy && (
        <div className="muted" style={{ marginTop: 10, fontSize: 11 }}>
          {session.matches.length} kayıt eşleştirildi. <strong>İncele</strong>{" "}
          sekmesinden tabloya bakabilirsin.
        </div>
      )}
    </div>
  );
}

/**
 * Read-only preview of items. Renders ALL rows (no truncation) — the
 * operator asked to see the complete payload before clicking "AI'ı
 * çalıştır", especially in clustering mode where the LLM-side
 * representatives differ from the original subset. The scroll container
 * is `max-height: 220px` in CSS so the table doesn't push other UI
 * off-screen on a 2700-item HAR.
 *
 * `title`  — header label. Pass a different label per table when two
 *             are shown (subset vs. representatives).
 * `accent` — when "clustering", the header gets an accent tint so the
 *             operator can visually tell "this is the LLM-side list".
 */
function PreviewTable({
  items,
  title = "AI'ya gönderilecek kayıtlar (önizleme)",
  accent,
}: {
  items: import("../../types.js").UnmatchedItem[];
  title?: string;
  accent?: "clustering";
}) {
  return (
    <div
      className="preview-table"
      style={
        accent === "clustering"
          ? { borderColor: "var(--accent)" }
          : undefined
      }
    >
      <div className="preview-table__head">
        <span>
          {accent === "clustering" ? (
            <Layers size={10} style={{ verticalAlign: "middle", marginRight: 3 }} />
          ) : (
            <ListChecks size={10} style={{ verticalAlign: "middle" }} />
          )}{" "}
          {title}
        </span>
        <span>{items.length.toLocaleString("tr-TR")} satır</span>
      </div>
      <div className="preview-table__scroll">
        {items.map((it) => (
          <div key={it.transactionId} className="preview-table__row">
            <span className="preview-table__cell preview-table__cell--meta">
              #{it.transactionId}
            </span>
            <span className="preview-table__cell preview-table__cell--meta">
              {it.phone}
            </span>
            <span className="preview-table__cell preview-table__cell--kw">
              {it.keyword1 || "·"}
            </span>
            <span className="preview-table__cell preview-table__cell--kw">
              {it.keyword2 || "·"}
            </span>
            <span className="preview-table__cell">{it.msgContent || "·"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
