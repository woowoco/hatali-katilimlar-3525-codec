import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import {
  ListChecks,
  Square,
  CheckSquare,
  Loader2,
  Copy,
  X,
  Search,
  Zap,
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  BookPlus,
  KeyRound,
} from "lucide-react";
import {
  buildKeywordRows,
  categorize,
  needsReview,
  resolveFirmForTx,
  BULK_COPY_FORMATS,
  bulkCopyLabel,
  formatTxIdsForCopy,
  groupByFirm,
  type BulkCopyFormat,
  type KeywordRow,
} from "../../lib/ai.js";
import { chargeOnce } from "../../lib/charger.js";
import { loadSession, loadSettings, loadOverrides, reconcileReceipt, notePendingCharge, sessionLock, startPendingCharge, settlePendingCharge, pendingCharges, receiptKey, subscribeStorageKey, type PendingCharge, updateSession, type SessionState } from "../../lib/store.js";
import { firmParts, searchDoc, searchMatcher, type SearchDoc } from "../../lib/firms.js";
import { learnMatches, undoLearned, type LearnResult, type MemorySource } from "../../lib/memory.js";
import type { ItemMatch, Customer, UnmatchedItem } from "../../types.js";
import { CODEC_ACCOUNT_EU_ID, CODEC_ACCOUNT_NAME } from "../../types.js";
import type { RouteCtx } from "../App.js";
import { FirmDialog } from "./FirmDialog.js";
import { FirmKeys } from "./FirmKeys.js";
import { keywordFinder, type FoundKeyword } from "../../lib/keyword.js";
import { RowChunk } from "./RowChunk.js";
import { useKeepPlace } from "./useKeepPlace.js";
import { AddRuleInlinePopover } from "./AddRuleInlinePopover.js";
import { useToast } from "./Toast.js";

const EMPTY_MATCHES: ItemMatch[] = [];

type RowFilter = "all" | "high" | "medium" | "low" | "codec";

// Rows are drawn in blocks of this size, only near the visible area.
const CHUNK_SIZE = 40;
/** Firms named in the selection bar before it falls back to a count. */
const FIRMS_IN_BAR = 4;

const CONFIDENCE_LABEL: Record<ItemMatch["confidence"], string> = { high: "Yüksek", medium: "Orta", low: "Düşük" };
const FILTER_LABEL: Record<RowFilter, string> = {
  all: "Tüm kayıtlar", high: "Güven: yüksek", medium: "Güven: orta", low: "Güven: düşük", codec: "Codec listesi",
};

// Stable empty Set used in place of `chargedSet` when calling
// `buildKeywordRows`. We deliberately want buildKeywordRows to keep ALL
// matches (including just-charged ones) in the underlying rows, and
// filter charged items at the `visibleRows` layer instead. Why:
//
//   1. The heavy stage-1 effect that runs buildKeywordRows must stay
//      stable when `session.chargedIds` changes — otherwise a single
//      successful charge would re-run the deferred 2-RAF pipeline and
//      flash the skeleton.
//   2. buildKeywordRows already drops charged txIds entirely; if we
//      passed the real `chargedSet`, rows would shrink on every charge
//      and downstream caches would invalidate.
//   3. visibleRows already runs on every render, so adding a charged
//      filter there is free (it's a single Set.has lookup per row).
const EMPTY_CHARGED: ReadonlySet<number> = new Set<number>();

function verifyChargeSelection(current: SessionState, firmId: string, ids: readonly number[], receipts: PendingCharge[] = []) {
  const blocked = new Set([...current.chargedIds, ...current.ignoredIds, ...receipts.flatMap(receipt => receipt.ids)]);
  const rows = buildKeywordRows(current.matches ?? [], blocked, { txFirmOverrides: current.txFirmOverrides });
  const group = groupByFirm(rows, current.firmOverrides, current.txFirmOverrides, EMPTY_CHARGED)
    .find(section => section.accountEuId === firmId);
  const allowed = new Set(group?.items.map(item => item.transactionId));
  if (ids.some(id => !allowed.has(id))) throw new Error("Seçim değişti veya işlem uzlaştırma bekliyor.");
}

/**
 * İncele & Ücretlendir ekranı.
 *
 * MİMARİ (bkz. `docs/SAFETY-CONTRACT.md` ve plan §B–§D):
 * - AI keyword row'ları `KeywordRow` olarak gelir (`buildKeywordRows`).
 * - Her txId `resolveFirmForTx` ile GEÇERLİK ANINDAKİ firmasına çözülür.
 * - `groupByFirm` bunları firma-bazlı düz tablolara dizer; her section =
 *   tek firma, içinde tüm txId'leri (farklı keyword row'larından gelen).
 * - Selection DÜZ `Set<number>` — rowKey değil txId tutarız, böylece
 *   reassign sonrası bile txId kaybolmaz.
 * - `chargeFirm` section başına tetiklenir, charge anında HER txId'i
 *   yeniden çözer; Set<accountEuId>.size > 1 ise POST'a hiç geçmez
 *   (cross-firm bulaşma savunması — `chargeOnce`'daki UUID guard ile
 *   birlikte 2. katman).
 */
export function StepReview() {
  const ctx = useOutletContext<RouteCtx>();
  const { settings, session, setSession } = ctx;
  const toast = useToast();

  // Cross-firm bulaşma riski: global ActionBar'ı KALDIRDIK. Her section'ın
  // kendi footer'ında "Seçili (N) Ücretlendir" butonu var; UI yalnızca
  // section.accountEuId'ye yönlendirir.
  const [busyFirms, setBusyFirms] = useState<ReadonlySet<string>>(new Set());
  const chargeInFlight = useRef(new Set<string>());
  const [sendingFirm, setSendingFirm] = useState<string | null>(null);
  const [chargeFailure, setChargeFailure] = useState<{ firm: string; detail: string } | null>(null);
  const reviewMounted = useRef(true);
  useEffect(() => {
    reviewMounted.current = true;
    return () => { reviewMounted.current = false; };
  }, []);
  const chargeLock = (accountEuId: string) => "3525-manual-charge:" + receiptKey(settings.demoMode) + ":" + accountEuId;
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RowFilter>("all");

  // Düz seçim — Set<number>. reassign sonrası bile txId kaybolmaz,
  // sadece section'ı değişir (groupByFirm yeni section'a dizer).
  const [selected, setSelected] = useState<Set<number>>(new Set());

  // Filtre toolbar'ı
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  // Tablo hücrelerinde msgContent kolonu göster/gizle (popup-scoped).
  const [showMsgContent, setShowMsgContent] = useState(true);

  /** Records waiting for a choice in the firm dialog. */
  const [picking, setPicking] = useState<number[] | null>(null);
  // Undo runs seconds later from a toast and must see the latest session.
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const itemsById = useMemo(() => {
    const m = new Map<number, UnmatchedItem>();
    for (const it of session.items) m.set(it.transactionId, it);
    return m;
  }, [session.items]);

  const [pending, setPending] = useState<PendingCharge[]>([]);
  useEffect(() => {
    let current = true;
    const key = receiptKey(settings.demoMode);
    const off = subscribeStorageKey<PendingCharge[]>(key, entries => {
      current = false;
      setPending(entries ?? []);
    });
    pendingCharges(settings.demoMode).then(entries => { if (current) setPending(entries); }).catch(err => setError(String(err)));
    return () => { current = false; off(); };
  }, [settings.demoMode]);
  const sourceMatches = session.source === (settings.demoMode ? "demo" : "live");
  const searchDocs = useMemo(() => new Map(session.items.map(item => [item.transactionId, [
    searchDoc("#" + item.transactionId),
    searchDoc([item.keyword1, item.keyword2, item.msgContent].filter(Boolean).join(" ")),
  ]])), [session.items]);
  const searchHit = useMemo(() => searchMatcher(deferredSearch), [deferredSearch]);
  const chargedSet = useMemo(
    () => new Set([...session.chargedIds, ...pending.flatMap(p => p.ids)]),
    [session.chargedIds, pending],
  );

  const ignoredSet = useMemo(
    () => new Set(session.ignoredIds ?? []),
    [session.ignoredIds],
  );

  /**
   * Render pipeline.
   *
   * Why this is two-stage (not a single `useMemo`):
   * -----------------------------------------------
   * A 700-item run needs ~50ms of `buildKeywordRows` + ~50ms of
   * `groupByFirm` + ~300–600ms of DOM mount (per-row `<select>` ×
   * customer `<option>`). Doing all of that in one render freezes the
   * popup for the whole block. Splitting it across one paint keeps the
   * skeleton visible during the heavy compute, and lets React commit
   * the DOM-mount step after the user has visual confirmation that
   * something is happening.
   *
   * Each effect owns its OWN cancel handle. Earlier we tried sharing a
   * `cancelRafRef` across three effects, but Effect B's RAF-for-
   * groupByFirm would cancel Effect C's reveal-tick RAFs (or vice
   * versa), which manifested as "data doesn't load on entry" / "flash
   * on every checkbox click". Local cancellation per effect is simpler
   * and removes that race.
   *
   * Stage 1 (heavy):  defer `buildKeywordRows` over 2 RAFs so the
   *                  skeleton has a frame to paint first.
   * Stage 2 (light): `groupByFirm` runs as a `useMemo` — ~50ms is
   *                  fast enough to be synchronous and avoids the
   *                  stage race entirely.
   *
   * No progressive reveal: we render all sections at once when ready.
   * The remaining freeze is the DOM mount cost. Reducing that would
   * need virtualization, which is out of scope.
   *
   * Threshold: ≤30 matches runs synchronously (one frame, no flash).
   */
  type RenderPhase = "skeleton" | "ready";
  const matches = session.matches ?? EMPTY_MATCHES;
  const matchesLen = matches.length;
  const isHeavy = matchesLen > 30;

  const [phase, setPhase] = useState<RenderPhase>(
    matchesLen === 0 || !isHeavy ? "ready" : "skeleton",
  );
  const [rows, setRows] = useState<KeywordRow[]>([]);
  const built = useRef(false);

  // --- Stage 1: buildKeywordRows, deferred -----------------------------
  // Owns its own cancel handle — no sharing with stage 2. Cleanups
  // cancel the in-flight RAF chain for this effect only.
  //
  // CRITICAL: `chargedSet` and `ignoredSet` are INTENTIONALLY not deps.
  // Charging or removing txIds updates session state; if either Set were
  // listed here, the effect would re-run, the skeleton would flash, and
  // the table would re-mount. Both filters run at `visibleRows` instead.
  useEffect(() => {
    let cancelled = false;
    let innerRafId = 0;
    let outerRafId = 0;

    if (matchesLen === 0) {
      setRows([]);
      setPhase("ready");
      return () => {
        cancelled = true;
        cancelAnimationFrame(innerRafId);
        cancelAnimationFrame(outerRafId);
      };
    }

    // Pass a STABLE EMPTY set to buildKeywordRows — charged and ignored
    // filtering happen downstream at visibleRows level. See comment above.
    const emptyCharged: ReadonlySet<number> = EMPTY_CHARGED;

    // Synchronous for small lists and after the first build. A skeleton on every
    // assignment would remount the list and close what the operator opened.
    if (!isHeavy || built.current) {
      const r = buildKeywordRows(matches, emptyCharged, {
        firmOverrides: session.firmOverrides,
        txFirmOverrides: session.txFirmOverrides,
      });
      if (cancelled) return () => {
        cancelled = true;
        cancelAnimationFrame(innerRafId);
        cancelAnimationFrame(outerRafId);
      };
      setRows(r);
      setPhase("ready");
      return () => {
        cancelled = true;
        cancelAnimationFrame(innerRafId);
        cancelAnimationFrame(outerRafId);
      };
    }

    // Heavy path: skeleton → ready across 2 RAFs.
    setRows([]);
    setPhase("skeleton");

    outerRafId = requestAnimationFrame(() => {
      if (cancelled) return;
      innerRafId = requestAnimationFrame(() => {
        if (cancelled) return;
        const r = buildKeywordRows(matches, emptyCharged, {
          firmOverrides: session.firmOverrides,
        txFirmOverrides: session.txFirmOverrides,
        });
        if (cancelled) return;
        built.current = true;
        setRows(r);
        setPhase("ready");
      });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(outerRafId);
      cancelAnimationFrame(innerRafId);
    };
  }, [matches, session.firmOverrides, session.txFirmOverrides, matchesLen, isHeavy]);

  const customersById = useMemo(() => {
    const m = new Map<string, Customer>();
    for (const c of session.customers) if (!m.has(c.acntEuId)) m.set(c.acntEuId, c);
    return m;
  }, [session.customers]);

  /**
   * visibleRows is a pure derivation from `rows` + filter + search +
   * chargedSet + ignoredSet. It runs synchronously and is cheap (≤O(N) filter pass
   * on already-grouped KeywordRow objects), so it stays a `useMemo`.
   *
   * Charged-txId filtering happens HERE, not in `buildKeywordRows`.
   * Reasoning: charging updates `session.chargedIds` every time, which
   * would re-trigger the heavy stage-1 effect if it were a dep. Keeping
   * the filter at this layer means the table re-derives "without these
   * N rows" instantly on each charge, with no skeleton flash.
   */
  const { visibleRows, hiddenByFilter } = useMemo(() => {
    if (phase === "skeleton") return { visibleRows: [], hiddenByFilter: 0 };
    let r = rows;

    // Drop fully-charged rows: if every ItemMatch in a KeywordRow has
    // already been charged, the whole row is empty — no point showing
    // it. We keep partially-charged rows and let the per-row renderer
    // skip the already-charged cells.
    if (chargedSet.size > 0) {
      r = r
        .map((row) => {
          const remaining = row.matches.filter(
            (m) => !chargedSet.has(m.transactionId),
          );
          return remaining.length === row.matches.length
            ? row
            : { ...row, matches: remaining };
        })
        .filter((row) => row.matches.length > 0);
    }

    // Ignoring a txId is a small session update. Filter it here so the
    // heavy row-building stage does not show its skeleton again.
    if (ignoredSet.size > 0) {
      r = r
        .map((row) => {
          const remaining = row.matches.filter(
            (m) => !ignoredSet.has(m.transactionId),
          );
          return remaining.length === row.matches.length
            ? row
            : { ...row, matches: remaining };
        })
        .filter((row) => row.matches.length > 0);
    }

    if (searchHit) {
      const firmDocs = new Map<string, SearchDoc>();
      const firmDoc = (name: string | null) => {
        const key = name ?? CODEC_ACCOUNT_NAME;
        if (!firmDocs.has(key)) {
          const { head, company } = firmParts(key);
          firmDocs.set(key, searchDoc(head + " " + company));
        }
        return firmDocs.get(key);
      };
      r = r.flatMap(row => {
        const hits = row.matches.filter(match => searchHit(...(searchDocs.get(match.transactionId) ?? []), firmDoc(
          resolveFirmForTx(match.transactionId, row, session.firmOverrides, session.txFirmOverrides, match).accountName)));
        return hits.length === 0 ? [] : [{ ...row, matches: hits }];
      });
    }
    const beforeFilter = r.reduce((sum, row) => sum + row.matches.length, 0);

    if (filter === "codec") {
      r = r.filter((x) => x.group === "__codec_fallback__");
    } else if (filter !== "all") {
      r = r.filter(
        (x) => x.worstConfidence === filter && x.group !== "__codec_fallback__",
      );
    }
    return { visibleRows: r, hiddenByFilter: beforeFilter - r.reduce((sum, row) => sum + row.matches.length, 0) };
  }, [rows, filter, searchHit, phase, chargedSet, ignoredSet, searchDocs, session.firmOverrides, session.txFirmOverrides]);

  // --- Stage 2: groupByFirm as a useMemo ----------------------------------
  // Synchronous. ~50ms for 700 rows is fast enough to take as a single
  // hit, and it eliminates the Effect-B-vs-Effect-C race we hit when
  // groupByFirm itself was deferred. Selection/filter/reassign all
  // funnel through here and produce a stable result for the renderer.
  const groupedSections = useMemo(() => {
    if (phase !== "ready") return [];
    return groupByFirm(
      visibleRows,
      session.firmOverrides,
      session.txFirmOverrides,
      EMPTY_CHARGED,
    );
  }, [visibleRows, session.firmOverrides, session.txFirmOverrides, phase]);
  const firmSections = useMemo(() => groupedSections.map(section => ({
    ...section, selectedCount: section.items.reduce((n, i) => n + Number(selected.has(i.transactionId)), 0),
  })), [groupedSections, selected]);
  const selectedFirms = firmSections.filter(section => section.selectedCount > 0);

  const listRef = useRef<HTMLDivElement>(null);
  const firmKeys = useMemo(() => groupedSections.map(section => section.firmKey), [groupedSections]);
  useKeepPlace(listRef, firmKeys, filter + deferredSearch);
  const goToFirm = (firmKey: string) =>
    listRef.current?.querySelector(`[data-firm-key="${firmKey}"]`)?.scrollIntoView();

  // --- Seçim yardımcıları -------------------------------------------------

  /**
   * Shift+click range selection için son plain-click txId'sini tutar.
   * Anchor shift+click'lerde SABİT kalır — operatör zincirleme range
   * seçebilir (A → shift+B → shift+C). Sadece plain click (modifier'sız)
   * anchor'ı hareket ettirir.
   */
  const [anchor, setAnchor] = useState<number | null>(null);

  /**
   * Range selection için global sıra haritası: ekranda görünen tüm
   * txId'ler section sırasına göre düzleştirilmiş bir listede. Section
   * sınırlarını aşan range'ler (A bir section'ta, B başka section'ta)
   * doğru çalışsın diye bu map gerekli.
   *
   * firmSections değiştikçe yeniden hesaplanır (yeni filtre / bulk
   * reassign sonrası). Charged/reassign edilmiş txId'ler bu listeye
   * girmez — sadece ekranda görünen txId'ler.
   */
  const txIdIndex = useMemo(() => {
    const toIndex = new Map<number, number>();
    const toTxId = new Map<number, number>();
    let i = 0;
    for (const section of groupedSections) {
      for (const item of section.items) {
        toIndex.set(item.transactionId, i);
        toTxId.set(i, item.transactionId);
        i++;
      }
    }
    return { toIndex, toTxId, size: i };
  }, [groupedSections]);

  /**
   * Tek txId toggle + range selection. Event modifier'ları:
   *
   *   plain click      → tek toggle, anchor = txId
   *   shift+click      → [anchor, txId] aralığındaki TÜM txId'leri SEÇ
   *                      (anchor değişmez; zincirleme range için)
   *   ctrl+shift+click → [anchor, txId] aralığındaki TÜM txId'leri
   *                      SEÇİMDEN ÇIKAR (seçili bloğu temizle)
   *
   * Hard rule: sadece onClick'ten çağrılır — scheduler / useEffect yok.
   */
  const toggleTx = (
    txId: number,
    event?: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) => {
    const shift = event?.shiftKey ?? false;
    const ctrl = event?.ctrlKey || event?.metaKey || false;

    // Plain click: toggle + anchor güncelle.
    if (!shift) {
      setSelected((cur) => {
        const next = new Set(cur);
        if (next.has(txId)) next.delete(txId);
        else next.add(txId);
        return next;
      });
      setAnchor(txId);
      return;
    }

    // Shift var → range modu. Anchor yoksa hedefin kendisini anchor
    // olarak kullan (range = tek txId).
    const anchorId = anchor ?? txId;
    const aIdx = txIdIndex.toIndex.get(anchorId);
    const bIdx = txIdIndex.toIndex.get(txId);
    if (aIdx == null || bIdx == null) {
      // Anchor ekranda yok (charged/reassign edilmiş). Plain toggle'a
      // düş ki operatör kilitlenmesin.
      setSelected((cur) => {
        const next = new Set(cur);
        if (next.has(txId)) next.delete(txId);
        else next.add(txId);
        return next;
      });
      setAnchor(txId);
      return;
    }
    const [lo, hi] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];

    setSelected((cur) => {
      const next = new Set(cur);
      for (let i = lo; i <= hi; i++) {
        const id = txIdIndex.toTxId.get(i);
        if (id == null) continue;
        if (ctrl) next.delete(id);   // ctrl+shift → range UNSELECT
        else next.add(id);            // shift       → range SELECT
      }
      return next;
    });
    // Anchor shift'te değişmez — zincirleme range için sabit kalsın.
  };

  const toggleSectionAll = (rowGroupIds: number[]) => {
    setSelected((cur) => {
      const next = new Set(cur);
      const allSelected = rowGroupIds.every((id) => next.has(id));
      if (allSelected) {
        for (const id of rowGroupIds) next.delete(id);
      } else {
        for (const id of rowGroupIds) next.add(id);
      }
      return next;
    });
  };

  const clearSelection = () => {
    setSelected(new Set());
    // Anchor da sıfırlansın — sonraki shift+click eski anchor'dan yanlış
    // range seçmesin.
    setAnchor(null);
  };

  // --- Reassign + charge ----------------------------------------------------

  /**
   * Kararı yerel firma hafızasına yaz. Ücretlendirme akışından bağımsızdır:
   * hafızaya ulaşılamazsa yalnız uyarı gösterilir.
   */
  const learn = async (ids: readonly number[], accountEuId: string, accountName: string, source: MemorySource): Promise<LearnResult | null> => {
    const items = ids.flatMap(id => itemsById.get(id) ?? []);
    if (settings.demoMode || !items.length) return null;
    try {
      return await learnMatches(settings.proxyUrl, items, accountEuId, accountName, source);
    } catch (err) {
      toast.push(`Karar hafızaya yazılamadı. ${err instanceof Error ? err.message : String(err)}`, "error");
      return null;
    }
  };

  const undoLearning = async (learned: LearnResult | null) => {
    if (learned?.changes.length) await undoLearned(settings.proxyUrl, learned.changes);
  };

  /**
   * Başarılı gönderim, firmanın onayıdır. Codec'e gönderilen metinler
   * öğrenilmez: firması kataloğa sonradan eklenirse Codec'e yapışıp kalırdı.
   */
  const learnCharged = async (ids: readonly number[], accountEuId: string, accountName: string | undefined) => {
    if (accountEuId === CODEC_ACCOUNT_EU_ID || !accountName) return;
    const learned = await learn(ids, accountEuId, accountName, "approved");
    if (learned?.changes.length) {
      toast.push(`${learned.changes.length} yeni metin ${firmParts(accountName).head} hafızasına eklendi.`, "info", {
        label: "Hafızadan çıkar",
        run: () => undoLearning(learned).catch(err => toast.push(String((err as Error).message), "error")),
      });
    }
  };

  /**
   * Kayıtları seçilen firmaya taşı (`txFirmOverrides`) ve istenirse metni
   * öğren. `chargeOnce` çağırmaz; gönderim için ayrıca firmanın
   * "Ücretlendir" butonuna basmak gerekir. Codec seçimi de açık bir kayıttır,
   * silinirse kayıt eski öneriye dönerdi.
   */
  const assignFirm = async (selection: readonly number[], accountEuId: string, remember: boolean) => {
    const ids = new Set(selection);
    const accountName = accountEuId === CODEC_ACCOUNT_EU_ID
      ? CODEC_ACCOUNT_NAME : (customersById.get(accountEuId)?.name ?? null);
    const before = session.txFirmOverrides;
    const nextOverrides = { ...before };
    for (const id of ids) nextOverrides[id] = { accountEuId, accountName };
    // Taşınan kayıtlar eski firmada seçili kalmasın.
    const prevSelected = selected;
    setSelected((cur) => new Set([...cur].filter(id => !ids.has(id))));
    setAnchor(null);
    setSession({ ...session, txFirmOverrides: nextOverrides });
    try {
      setSession(await updateSession(session, { txFirmOverrides: nextOverrides }));
    } catch (err) {
      // Persist başarısızsa UI'ı geri al; operatör taşıma uygulandı sanıp
      // charge ederse yanlış firmaya gidebilir.
      setSession(session);
      setSelected(prevSelected);
      toast.push(`Firma değiştirilemedi: ${err instanceof Error ? err.message : String(err)}`, "error");
      return;
    }
    const learned = remember ? await learn([...ids], accountEuId, accountName ?? "", "corrected") : null;
    const undo = async () => {
      try {
        const current = sessionRef.current;
        const restored = { ...current.txFirmOverrides };
        for (const id of ids) {
          // Gönderilmiş veya sonradan yeniden taşınmış kayda dokunma.
          if (current.chargedIds.includes(id) || restored[id]?.accountEuId !== accountEuId) continue;
          if (before[id]) restored[id] = before[id];
          else delete restored[id];
        }
        setSession(await updateSession(current, { txFirmOverrides: restored }));
        await undoLearning(learned);
      } catch (err) {
        toast.push(`Geri alınamadı: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    };
    const known = learned ? learned.changes.length + learned.confirmed : 0;
    toast.push(`${ids.size} kayıt ${firmParts(accountName).head} firmasına taşındı${known ? " ve hafızaya yazıldı" : ""}.`,
      "success", { label: "Geri al", run: undo });
  };

  /**
   * Tek tıkla Codec: pencere açılmaz, metin hafızaya yazılmaz. Firması
   * bulunamayan kaydın metni öğrenilirse ileride hep Codec'te kalırdı.
   */
  const assignCodec = (ids: readonly number[]) => void assignFirm(ids, CODEC_ACCOUNT_EU_ID, false);

  /**
   * Firma başlığındaki "Ücretlendir" butonu. Cross-firm bulaşma
   * savunmasının 2. katmanı burada:
   *
   *   1. POST'a gönderilecek HER txId'i `resolveFirmForTx` ile yeniden
   *      çöz. Section başlığındaki accountEuId'ye GÜVENME — render arasında
   *      yapılmış reassign'ı kaçırırsın.
   *   2. Çözünlenen firmaların `Set<accountEuId>.size > 1` ise POST'a
   *      HİÇ GEÇME; toast ile operator'ı uyar.
   *   3. Çözünlenen firmaların hepsi aynıysa, tek firmaya charge et.
   *   4. TxId hâlâ section'daysa ama artık section.accountEuId'ye
   *      çözünmüyorsa (reassign olmuş), sessizce DROPPED listesine ekle.
   *      Plan'daki "geçersiz txId'i otomatik dropped" davranışı.
   *
   * `chargeOnce`'daki `validateAccountEuId` (null/"null"/<32 char guard)
   * 3. katman — handler burada onu zaten geçerli bir UUID ile çağırır,
   * ama defense-in-depth olarak orada da kontrol var.
   */
  const chargeFirm = async (
    section: { accountEuId: string },
    requestedIds: number[],
    savedRequest?: PendingCharge,
  ) => {
    const firmId = section.accountEuId;
    if (!requestedIds.length || !sourceMatches || chargeInFlight.current.has(firmId)) return;
    chargeInFlight.current.add(firmId);
    setBusyFirms(new Set(chargeInFlight.current));
    setChargeFailure(null);
    let recorded = savedRequest;
    try {
      await navigator.locks.request(chargeLock(firmId), { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Bu firmaya başka bir gönderim sürüyor.");
        // The short storage lock ends before the POST. Other firms can start
        // while this request is waiting for its response.
        const { config, customer, receipt, loadId } = await sessionLock(async () => {
          const [current, config, receipts] = await Promise.all([
            loadSession(), loadSettings(), pendingCharges(settings.demoMode),
          ]);
          if (!session.loadId || current.loadId !== session.loadId || current.analysisId !== session.analysisId ||
              current.source !== session.source || config.demoMode !== settings.demoMode ||
              config.sessionId !== settings.sessionId) throw new Error("Oturum değişti. Verileri yeniden yükleyin.");
          const existing = savedRequest && receipts.find(entry =>
            entry.accountEuId === firmId && entry.sentAt === savedRequest.sentAt);
          if (savedRequest && existing?.phase !== "queued") throw new Error("Bu kayıt artık gönderilmemiş durumda değil.");
          if (existing?.loadId && existing.loadId !== current.loadId) {
            throw new Error("Bu istek önceki veri yüklemesine ait. Kuyruktan çıkarıp güncel listeden yeniden seçin.");
          }
          const ids = existing?.ids ?? [...new Set(requestedIds)];
          verifyChargeSelection(current, firmId, ids, receipts.filter(entry => entry !== existing));
          const customer = current.customers.find(c => c.acntEuId === firmId);
          if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(firmId) || (!customer && firmId !== CODEC_ACCOUNT_EU_ID)) {
            throw new Error("Firma güncel katalogda bulunamadı.");
          }
          const receipt: PendingCharge = existing ?? {
            ids, accountEuId: firmId, sentAt: new Date().toISOString(), confirmed: false, phase: "queued",
            loadId: current.loadId,
          };
          if (!existing) await chrome.storage.local.set({ [receiptKey(config.demoMode)]: [...receipts, receipt] });
          return { config, customer, receipt, loadId: current.loadId };
        });
        recorded = receipt;
        const sentIds = new Set(receipt.ids);
        setSelected(currentIds => new Set([...currentIds].filter(id => !sentIds.has(id))));
        await navigator.locks.request("3525-charge-dispatch", async () => {
          if (!reviewMounted.current) return;
          await startPendingCharge(config.demoMode, receipt, session, config.sessionId,
            current => verifyChargeSelection(current, firmId, receipt.ids));
          setSendingFirm(firmId);
          try {
            const result = await chargeOnce(config.sessionId, firmId, customer?.name ?? CODEC_ACCOUNT_NAME,
              receipt.ids, null, config.demoMode);
            if (!result.ok) {
              if (result.record.resultCode !== null && !result.auditError) {
                await settlePendingCharge(config.demoMode, receipt, loadId, "rejected");
              }
              throw new Error(result.record.resultDetails ?? "Ücretlendirme sonucu doğrulanamadı.");
            }
            await settlePendingCharge(config.demoMode, receipt, loadId, result.auditError ? "confirmed" : "success");
            if (result.auditError) throw new Error("Sunucu onayladı. Geçmiş kaydı yazılamadı: " + result.auditError);
            // Update only the charged IDs so the open list keeps its state.
            setSession(view => view.loadId === loadId
              ? { ...view, chargedIds: [...new Set([...view.chargedIds, ...receipt.ids])] }
              : view);
            toast.push(receipt.ids.length + " işlem ücretlendirildi.", "success");
            void learnCharged(receipt.ids, firmId, customer?.name);
          } finally {
            setSendingFirm(null);
          }
        });
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setChargeFailure({ firm: firmLabel(firmId), detail });
      if (recorded) await notePendingCharge(settings.demoMode, recorded, detail).catch(console.error);
    } finally {
      chargeInFlight.current.delete(firmId);
      setBusyFirms(new Set(chargeInFlight.current));
    }
  };

  /**
   * Tek txId'i tablodan kaldır (charge etmeden). `session.ignoredIds`'e
   * eklenir, `buildKeywordRows` filtreler.
   */
  const removeTxId = async (txId: number) => {
    const currentIgnored = session.ignoredIds ?? [];
    if (currentIgnored.includes(txId)) return;
    const next = { ...session, ignoredIds: [...currentIgnored, txId] };
    setSession(next);
    try {
      setSession(await updateSession(session, { ignoredIds: next.ignoredIds }));
    } catch (err) {
      setSession(session);
      toast.push(
        `Kayıt listeden kaldırılamadı: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  const copySingle = async (txId: number) => {
    try {
      await navigator.clipboard.writeText(String(txId));
      toast.push(`#${txId} kopyalandı`, "info");
    } catch (err) {
      toast.push(
        `Kopyalama başarısız: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  /**
   * Seçili txId'leri istenen formatta clipboard'a kopyala. Caller her
   * section'ın kendi footer'ındaki buton grubundan tetikler; formatTxIdsForCopy
   * pure helper, UI sadece sonucu panoya yazar.
   *
   * Hard rule: bu fonksiyon YALNIZCA button.onClick'ten çağrılır
   * (useEffect / scheduler YOK). Şu an mock ortamda bile olsa production'da
   * clipboard API'si ancak user-gesture içinde çalışır.
   */
  const copySelection = async (
    ids: number[],
    format: BulkCopyFormat,
    sectionLabel: string,
  ) => {
    if (ids.length === 0) {
      toast.push("Kopyalanacak seçili kayıt yok", "error");
      return;
    }
    const text = formatTxIdsForCopy(ids, format);
    if (text === null) {
      toast.push("Kopyalanacak seçili kayıt yok", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.push(
        `${sectionLabel}: ${ids.length} işlem numarası ${bulkCopyLabel(format)} biçiminde kopyalandı`,
        "success",
      );
    } catch (err) {
      toast.push(
        `Kopyalama başarısız: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  // --- Özet sayaçları ------------------------------------------------------

  const reconcile = async (receipt: PendingCharge, succeeded: boolean) => {
    const message = succeeded ? "Bu işlemlerin sunucuda ücretlendirildiğini teyit ediyor musunuz?" :
      "Bu işlemlerin sunucuda ücretlendirilmediğini doğruladınız mı? İşlemler yeniden seçilebilir olacak.";
    if (!receipt.confirmed && !window.confirm(message)) return;
    try {
      await navigator.locks.request(chargeLock(receipt.accountEuId), { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Bu firmanın gönderimi sürüyor.");
        setSession(await reconcileReceipt(settings.demoMode, receipt, succeeded));
        if (succeeded) void learnCharged(receipt.ids, receipt.accountEuId, customersById.get(receipt.accountEuId)?.name);
      });
    } catch (err) { setError(String(err)); }
  };

  const cancelUnsent = async (receipt: PendingCharge) => {
    try {
      await navigator.locks.request(chargeLock(receipt.accountEuId), { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Bu firma için kuyruk hâlâ işleniyor.");
        const receipts = await pendingCharges(settings.demoMode);
        if (!receipts.some(entry => entry.accountEuId === receipt.accountEuId &&
            entry.sentAt === receipt.sentAt && entry.phase === "queued")) {
          throw new Error("Gönderim durumu değişti.");
        }
        await settlePendingCharge(settings.demoMode, receipt, session.loadId, "rejected");
      });
    } catch (err) { setError(String(err)); }
  };

  const findKeyword = useMemo(() => keywordFinder(session.customers), [session.customers]);

  const firmLabel = (accountId: string) => accountId === CODEC_ACCOUNT_EU_ID
    ? CODEC_ACCOUNT_NAME : customersById.has(accountId) ? firmParts(customersById.get(accountId)!.name).head : "Firma " + accountId.slice(0, 8);

  const visibleCount = groupedSections.reduce((sum, section) => sum + section.items.length, 0);
  const selectedTotal = selected.size;
  const [reviewLimit, setReviewLimit] = useState(15);
  const [manualSearch, setManualSearch] = useState("");
  const [localRetry, setLocalRetry] = useState(false);
  const unresolved = matches.filter(m => m && needsReview(m) && !session.txFirmOverrides[m.transactionId] &&
    !chargedSet.has(m.transactionId) && !ignoredSet.has(m.transactionId));
  const manualHit = searchMatcher(manualSearch);
  const manualRows = manualHit
    ? unresolved.filter(match => manualHit(...(searchDocs.get(match.transactionId) ?? []))) : unresolved;
  const [manualOpen, setManualOpen] = useState(false);
  const manualRef = useRef<HTMLDetailsElement>(null);

  // Records that fit the search but are not in the firm list below.
  const countHits = (ids: Iterable<number>) => searchHit
    ? [...ids].filter(id => searchHit(...(searchDocs.get(id) ?? []))).length : 0;
  const waitingHits = countHits(unresolved.map(match => match.transactionId));
  const sentHits = countHits(chargedSet);
  const removedHits = countHits([...ignoredSet].filter(id => !chargedSet.has(id)));
  const showWaitingHits = () => {
    setManualSearch(search);
    setReviewLimit(15);
    setManualOpen(true);
    requestAnimationFrame(() => manualRef.current?.scrollIntoView?.());
  };

  const manualGroups = new Map<string, ItemMatch[]>();
  for (const match of manualRows) {
    const candidates = match.candidateAccountIds;
    const key = candidates?.length ? candidates.join(",") : String(match.transactionId);
    const group = manualGroups.get(key) ?? [];
    group.push(match);
    manualGroups.set(key, group);
  }
  const groupedManual = [...manualGroups.values()];

  const resolveMissingLocally = async () => {
    const missing = new Set(unresolved.map(match => match.transactionId));
    const items = session.items.filter(item => missing.has(item.transactionId));
    if (!items.length || localRetry || !sourceMatches) return;
    setLocalRetry(true);
    try {
      const result = await categorize(settings.proxyUrl, settings.model, items, session.customers,
        await loadOverrides(), undefined, { localOnly: true, demoMode: settings.demoMode });
      const recovered = new Map(result.matches.filter(match => match?.reviewStatus === "suggested" ||
        (match?.reviewStatus === "conflict" && match.candidateAccountIds?.length))
        .map(match => [match.transactionId, match]));
      if (recovered.size > 0) {
        const matches = session.matches?.map(match => match && (recovered.get(match.transactionId) ?? match));
        setSession(await updateSession(session, { matches }));
      }
      const resolved = [...recovered.values()].filter(match => match.reviewStatus === "suggested").length;
      toast.push(resolved > 0 ? resolved + " kayıt firma listesine taşındı."
        : recovered.size > 0 ? "Çakışan kayıtların aday firmaları güncellendi." : "Yeni yerel eşleşme bulunamadı.", "info");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalRetry(false);
    }
  };

  return (
    <div className="section review-page">
      <h2>İncele ve Ücretlendir</h2>
      <p className="page-intro">
        {groupedSections.length.toLocaleString("tr-TR")} firmada {visibleCount.toLocaleString("tr-TR")} kayıt bekliyor,{" "}
        {session.chargedIds.length.toLocaleString("tr-TR")} kayıt gönderildi. Bir firmanın Ücretlendir butonuna basmadan hiçbir kayıt gönderilmez.
      </p>

      {!sourceMatches && <div className="notice notice--danger" role="alert">Bu liste seçili moda ait değil, ücretlendirme kapalı. Listeyi yeniden çek.</div>}
      {error && <div className="notice notice--danger" role="alert">{error}</div>}
      {(pending.length > 0 || busyFirms.size > 0 || chargeFailure) && (
        <section className="review-charge-panel" aria-labelledby="review-charge-heading">
          <header className="review-charge-panel__header">
            <h3 id="review-charge-heading">Ücretlendirme kuyruğu</h3>
            <Link to="/history">Gönderim geçmişi</Link>
          </header>
          {chargeFailure && !pending.some(receipt => receipt.detail === chargeFailure.detail) && <p className="review-charge-panel__error" role="alert">
            <strong>{chargeFailure.firm}</strong> · {chargeFailure.detail}
          </p>}
          <ul className="review-charge-panel__list">
            {pending.map(receipt => {
              const active = busyFirms.has(receipt.accountEuId);
              const waiting = receipt.phase === "queued";
              const status = active ? (sendingFirm === receipt.accountEuId ? "Gönderiliyor" : "Sırada")
                : waiting ? "Gönderim başlamadı" : receipt.confirmed ? "Sunucu onayladı" : "Sonuç doğrulanamadı";
              const detail = receipt.detail ?? (active ? (waiting ? "Önceki gönderim tamamlanınca bu istek gönderilecek." : "Sunucu yanıtı bekleniyor.")
                : waiting ? "Bu istek sıradayken bu ekran kapanmış veya gönderim kesilmiş olabilir."
                : receipt.confirmed ? "Ücretlendirme başarılı. Bu cihazdaki işlem kaydı tamamlanmadı."
                : "Sunucudan kesin sonuç alınamadı. Yeniden göndermeden önce panelden işlem durumunu kontrol et.");
              return (
                <li className="review-charge-panel__row" key={receipt.accountEuId + ":" + receipt.sentAt}>
                  <div className="review-charge-panel__info">
                    <div><strong>{firmLabel(receipt.accountEuId)}</strong> <span>{receipt.ids.length} işlem</span></div>
                    <span className="review-charge-panel__status">{status}</span>
                    <p>{detail}</p>
                    <details className="review-charge-panel__ids">
                      <summary>İşlem kimlikleri</summary>
                      <div>{receipt.ids.join(", ")}</div>
                    </details>
                  </div>
                  {!active && <div className="review-charge-panel__actions">
                    {waiting ? <>
                      <button disabled={!sourceMatches} className="primary sm" onClick={() => void chargeFirm(receipt, receipt.ids, receipt)}>Gönder</button>
                      <button className="ghost sm" onClick={() => void cancelUnsent(receipt)}>Kuyruktan çıkar</button>
                    </> : <>
                      <button disabled={!sourceMatches} className="ghost sm" onClick={() => void reconcile(receipt, true)}>
                        {receipt.confirmed ? "Yerel kaydı tamamla" : "Ücretlendirildi"}
                      </button>
                      {!receipt.confirmed && <button disabled={!sourceMatches} className="ghost sm"
                        onClick={() => void reconcile(receipt, false)}>Ücretlendirilmedi</button>}
                    </>}
                  </div>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {unresolved.length > 0 && session.model !== null && session.model !== "yerel" && (
        <div className="notice">
          <span>{unresolved.length} kayıt için model kararı bekleniyor.</span>
          <Link to="/analyze">Eksik analizi tamamla</Link>
        </div>
      )}
      {unresolved.length > 0 && (manualOpen || session.model === null || session.model === "yerel") && (
        <details className="manual-review" ref={manualRef} open={manualOpen} onToggle={event => {
          // Toggle events of the details inside the table bubble in React.
          if (event.target === event.currentTarget) setManualOpen(event.currentTarget.open);
        }}>
          <summary className="manual-review__heading">Manuel inceleme <span>{unresolved.length} kayıt</span></summary>
          <div className="manual-review__toolbar">
            <input type="search" aria-label="Manuel incelemede ara" placeholder="İşlem no veya anahtar kelime ara"
              value={manualSearch} onChange={event => { setManualSearch(event.target.value); setReviewLimit(15); }} />
            <button className="ghost sm" disabled={localRetry || !sourceMatches}
              onClick={() => void resolveMissingLocally()}>{localRetry ? "Eşleştiriliyor…" : "Eksikleri yerelde eşleştir"}</button>
          </div>
          {manualRows.length === 0 ? <p className="manual-review__empty">Aramaya uyan kayıt yok.</p> : (
            <div className="manual-review__scroll">
              <table>
                <thead><tr><th scope="col">İşlem no</th><th scope="col">Anahtar kelimeler</th><th scope="col">Durum</th><th scope="col">Firma</th></tr></thead>
                <tbody>
                  {groupedManual.slice(0, reviewLimit).map(group => {
                    const match = group[0];
                    const item = itemsById.get(match.transactionId);
                    const keywords = [...new Set(group.flatMap(entry => {
                      const row = itemsById.get(entry.transactionId);
                      return [row?.keyword1, row?.keyword2].filter(Boolean);
                    }))].slice(0, 6);
                    const candidateFirms = (match.candidateAccountIds ?? []).map(id => customersById.get(id))
                      .filter((firm): firm is Customer => firm !== undefined);
                    return (
                      <tr key={match.transactionId}>
                        <td className="mono">{group.length === 1 ? "#" + match.transactionId : (
                          <details><summary>{group.length} işlem</summary>
                            <p>{group.map(entry => "#" + entry.transactionId).join(", ")}</p>
                          </details>
                        )}</td>
                        <td>
                          <div className="manual-review__keywords">{keywords.map((keyword, index) => <code key={index}>{keyword}</code>)}</div>
                          {group.length === 1 && item?.msgContent && <details><summary>Mesaj</summary><p>{item.msgContent}</p></details>}
                        </td>
                        <td>
                          <strong>{match.reviewStatus === "conflict" ? "Çakışmalı" : "Eşleşme bekliyor"}</strong>
                          <span className="manual-review__reason">{match.reasoning}</span>
                          {candidateFirms.map(firm => <span className="manual-review__reason" key={firm.acntEuId}>
                            {firm.name.replace(/\s+\([^()]*\)\s*$/, "")}
                          </span>)}
                        </td>
                        <td>
                          <button className="sm" onClick={() => setPicking(group.map(entry => entry.transactionId))}>{group.length > 1 ? group.length + " işleme firma seç" : "Firma seç"}</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {groupedManual.length > reviewLimit && <button className="ghost sm manual-review__more"
                onClick={() => setReviewLimit(limit => limit + 15)}>Daha fazla göster</button>}
            </div>
          )}
        </details>
      )}
      <div className="filter-bar review-toolbar">
        <div className="search-field toolbar-search">
          <Search size={14} />
          <input type="text" aria-label="Kayıtlarda ara" placeholder="Metin, firma veya işlem no ara" value={search} spellCheck={false}
            onChange={(e) => setSearch(e.target.value)} />
          {search && <button className="icon" aria-label="Aramayı temizle" onClick={() => setSearch("")}><X size={14} /></button>}
        </div>
        <select aria-label="Kayıt filtresi" value={filter} onChange={(e) => setFilter(e.target.value as RowFilter)}>
          {Object.entries(FILTER_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {firmSections.length > 1 && (
          <select aria-label="Firmaya git" value="" onChange={(e) => goToFirm(e.target.value)}>
            <option value="" disabled hidden>Firmaya git</option>
            {firmSections.map(({ firmKey, accountName, items }) => (
              <option key={firmKey} value={firmKey}>{firmParts(accountName).head} ({items.length})</option>
            ))}
          </select>
        )}
        <label className="check">
          <input type="checkbox" checked={showMsgContent} onChange={(e) => setShowMsgContent(e.target.checked)} /> Mesajı göster
        </label>
      </div>

      {picking && (
        <FirmDialog
          title={picking.length > 1 ? picking.length + " kaydın firması" : "Kaydın firması"}
          detail={picking.slice(0, 3).map(id => itemsById.get(id)).flatMap(item => item
            ? [[item.keyword1, item.keyword2, item.msgContent].filter(Boolean).join(" ").slice(0, 80)] : []).join(" · ")}
          customers={session.customers}
          canRemember={!settings.demoMode}
          onClose={() => setPicking(null)}
          onPick={(firm, remember) => { setPicking(null); void assignFirm(picking, firm.id, remember); }}
        />
      )}

      {searchHit && phase === "ready" && (hiddenByFilter > 0 || waitingHits > 0 || sentHits > 0 || removedHits > 0) && (
        <div className="notice search-elsewhere" role="status">
          <span>Aramaya uyan başka kayıtlar da var:</span>
          {hiddenByFilter > 0 && <button className="link" onClick={() => setFilter("all")}>{hiddenByFilter} kayıt filtre yüzünden gizli, filtreyi kaldır</button>}
          {waitingHits > 0 && <button className="link" onClick={showWaitingHits}>{waitingHits} kayıt firma kararı bekliyor, göster</button>}
          {sentHits > 0 && <span>{sentHits} kayıt gönderilmiş</span>}
          {removedHits > 0 && <span>{removedHits} kayıt listeden kaldırılmış</span>}
        </div>
      )}

      {phase === "skeleton" ? (
        <ReviewSkeleton matchesHint={matchesLen} />
      ) : firmSections.length === 0 ? (
        <div className="empty">
          <ListChecks size={32} className="icon" />
          <div className="title">Gösterilecek kayıt yok</div>
          <div className="hint">
            Filtreyi veya aramayı değiştir.
          </div>
        </div>
      ) : (
        <div className="review-table" ref={listRef}>
          {firmSections.map((section) => (
            <FirmSectionView
              key={section.firmKey}
              section={section}
              customers={session.customers}
              itemsById={itemsById}
              selected={selected}
              chargeDisabled={busyFirms.has(section.accountEuId) || !sourceMatches}
              sending={sendingFirm === section.accountEuId}
              showMsgContent={showMsgContent}
              searching={searchHit !== null}
              findKeyword={findKeyword}
              onToggle={toggleTx}
              onToggleSectionAll={toggleSectionAll}
              onCharge={(ids) => chargeFirm(section, ids)}
              proxyUrl={settings.proxyUrl}
              memoryReadOnly={settings.demoMode}
              onPickFirm={(txId) => setPicking([txId])}
              onCodec={(txId) => assignCodec([txId])}
              onCopy={copySingle}
              onBulkCopy={(ids, fmt) =>
                copySelection(ids, fmt, firmParts(section.accountName).head)
              }
              onRemove={removeTxId}
            />
          ))}
        </div>
      )}

      {selectedTotal > 0 && (
        <div className="selection-bar" role="region" aria-label="Seçili kayıtlar">
          <strong>{selectedTotal.toLocaleString("tr-TR")} kayıt seçili</strong>
          {selectedFirms.length <= FIRMS_IN_BAR ? selectedFirms.map(({ firmKey, accountName, selectedCount }) => (
            <button key={firmKey} className="link" title="Bu firmaya git" onClick={() => goToFirm(firmKey)}>
              {firmParts(accountName).head} ({selectedCount})
            </button>
          )) : <span>{selectedFirms.length} firmada</span>}
          <button onClick={() => setPicking([...selected])}><ArrowRightLeft size={14} /> Firmasını değiştir</button>
          {selectedFirms.some(({ accountEuId }) => accountEuId !== CODEC_ACCOUNT_EU_ID) && (
            <button title="Seçili kayıtları Codec'e taşı, ücretlendirme yapılmaz" onClick={() => assignCodec([...selected])}>Codec'e ata</button>
          )}
          <button className="ghost" onClick={clearSelection}>Seçimi kaldır</button>
        </div>
      )}

    </div>
  );
}

// --- Sub-components --------------------------------------------------------

interface FirmSectionViewProps {
  section: import("../../lib/ai.js").FirmSection;
  customers: Customer[];
  itemsById: Map<number, UnmatchedItem>;
  selected: Set<number>;
  chargeDisabled: boolean;
  sending: boolean;
  showMsgContent: boolean;
  /** Shows every hit: collapsed firms open and messages are not cut. */
  searching: boolean;
  /** Names the account's keyword that a record was assigned by. */
  findKeyword: ReturnType<typeof keywordFinder>;
  /**
   * Toggle a single txId. Optional event param drives shift+click
   * range selection at the parent (see StepReview.toggleTx).
   */
  onToggle: (
    txId: number,
    event?: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) => void;
  onToggleSectionAll: (ids: number[]) => void;
  onCharge: (ids: number[]) => void | Promise<void>;
  onPickFirm: (txId: number) => void;
  /** Moves the record to Codec without opening the dialog. Charges nothing. */
  onCodec: (txId: number) => void;
  proxyUrl: string;
  memoryReadOnly: boolean;
  onCopy: (txId: number) => void | Promise<void>;
  onBulkCopy: (ids: number[], format: BulkCopyFormat) => void | Promise<void>;
  onRemove: (txId: number) => void | Promise<void>;
}

/**
 * Bir firma = bir section. İçinde tüm txId'ler düz tabloda, başlıkta
 * yalnız bu firmanın seçili kayıtlarını gönderen "Ücretlendir" butonu.
 *
 * ÖNEMLİ: Bu buton SADECE bu section'ın txId'lerini charge eder.
 * Cross-firm bulaşma riski YOK — UI hiçbir zaman birden fazla firmayı
 * tek tıklamayla POST'lamaz (eski global ActionBar kaldırıldı).
 */
function FirmSectionView({
  section,
  customers,
  itemsById,
  selected,
  chargeDisabled,
  sending,
  showMsgContent,
  searching,
  findKeyword,
  onToggle,
  onToggleSectionAll,
  onCharge,
  onPickFirm,
  onCodec,
  proxyUrl,
  memoryReadOnly,
  onCopy,
  onBulkCopy,
  onRemove,
}: FirmSectionViewProps) {
  const toast = useToast();
  const totalIds = section.items.length;
  const allIds = useMemo(
    () => section.items.map((it) => it.transactionId),
    [section.items],
  );
  const allSelected =
    allIds.length > 0 && allIds.every((id) => selected.has(id));
  const someSelected =
    !allSelected && allIds.some((id) => selected.has(id));
  const isCodec = section.accountEuId === CODEC_ACCOUNT_EU_ID;
  const selectedIds = () => section.items.filter(it => selected.has(it.transactionId)).map(it => it.transactionId);
  const { head, company } = firmParts(section.accountName);

  // Which row's "save as permanent rule" popover is currently open.
  // Section-local state so only one row at a time can have a popover,
  // and navigating between sections naturally closes them all.
  const [showRules, setShowRules] = useState(false);
  const [popoverTxId, setPopoverTxId] = useState<number | null>(null);

  const [folded, setCollapsed] = useState(false);
  const collapsed = folded && !searching;
  const sectionRef = useRef<HTMLElement>(null);
  const toggleCollapsed = () => {
    // The header may be pinned far below the section's start. Return there first.
    if (!collapsed && (sectionRef.current?.getBoundingClientRect().top ?? 0) < 0) sectionRef.current?.scrollIntoView();
    setCollapsed(!collapsed);
  };
  const chunks = useMemo(() => Array.from({ length: Math.ceil(totalIds / CHUNK_SIZE) },
    (_, index) => section.items.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE)), [section.items, totalIds]);

  return (
    <section
      ref={sectionRef}
      className={`review-firm-section ${isCodec ? "codec" : ""}`}
      data-firm-key={section.firmKey}
    >
      <div className="review-firm-section__head">
        <button
          className="tx-row__check"
          onClick={() => onToggleSectionAll(allIds)}
          title={allSelected ? "Firmanın seçimini kaldır" : `Firmanın ${totalIds} kaydını seç`}
          aria-label={allSelected ? "Firmanın seçimini kaldır" : "Firmanın tümünü seç"}
        >
          {allSelected || someSelected
            ? <CheckSquare color="var(--accent)" style={{ opacity: allSelected ? 1 : 0.5 }} />
            : <Square color="var(--text-2)" />}
        </button>
        <button className="icon" disabled={searching} aria-expanded={!collapsed} aria-label={collapsed ? "Kayıtları aç" : "Kayıtları kapat"}
          title={collapsed ? "Kayıtları aç" : "Kayıtları kapat"} onClick={toggleCollapsed}>
          {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </button>
        <div className="firm-name">
          <strong>{head}</strong>
          <span title={section.accountName ?? undefined}>{isCodec ? "Firması bulunamayan kayıtlar" : company}</span>
        </div>
        <span className="muted">{totalIds} kayıt</span>
        {section.selectedCount > 0 && (
          <div className="copy-group" role="group" aria-label="Seçili işlem numaralarını kopyala">
            <Copy size={14} />
            {BULK_COPY_FORMATS.map((fmt) => (
              <button key={fmt} className="ghost sm" onClick={() => onBulkCopy(selectedIds(), fmt)}
                title={`Örnek: ${formatTxIdsForCopy([1001, 1002], fmt)}`}>{bulkCopyLabel(fmt)}</button>
            ))}
          </div>
        )}
        {!isCodec && section.accountEuId && (
          <button className="ghost" aria-expanded={showRules} onClick={() => setShowRules(open => !open)}><KeyRound size={14} /> Firma anahtarları</button>
        )}
        <button className="primary" onClick={() => onCharge(selectedIds())} disabled={chargeDisabled || section.selectedCount === 0}
          title={section.selectedCount ? `${head} firmasına tek istekle gönder` : "Önce kayıt seç"}>
          {sending ? <Loader2 size={14} className="spin" /> : <Zap size={14} />}
          Ücretlendir{section.selectedCount > 0 && ` (${section.selectedCount})`}
        </button>
      </div>
      {showRules && !isCodec && <FirmKeys proxyUrl={proxyUrl} accountEuId={section.accountEuId}
        accountName={section.accountName ?? head} readOnly={memoryReadOnly} />}

      {!collapsed && <div className="review-tx-scroll"><table className="review-tx-table">
        <thead>
          <tr>
            <th className="tx-check">
              <span className="sr-only">Seçim</span>
            </th>
            <th className="tx-id">İşlem no</th>
            <th className="tx-kw">Anahtar 1</th>
            <th className="tx-kw">Anahtar 2</th>
            {showMsgContent && <th className="tx-msg">Mesaj</th>}
            <th className="tx-matched">Eşleşen keyword</th>
            <th className="tx-conf">Güven</th>
            <th className="tx-firm-picker">Firma</th>
            <th className="tx-actions"><span className="sr-only">İşlemler</span></th>
          </tr>
        </thead>
        {chunks.map((chunk, index) => <RowChunk key={index} count={chunk.length} columns={showMsgContent ? 9 : 8}>{() =>
          chunk.map((item) => {
            const it = itemsById.get(item.transactionId);
            const isSelected = selected.has(item.transactionId);
            const isTxOverridden = item.source === "tx-override";
            const guessed = isTxOverridden || item.match.suggestionSource === "model";
            const found = it && !isCodec ? findKeyword(it, section.accountEuId, isTxOverridden ? "" : item.match.keywordGroup,
              isTxOverridden ? "operator" : guessed ? "model" : "catalog") : null;
            return (
              <tr
                key={item.transactionId}
                className={`${isSelected ? "selected" : ""} ${isTxOverridden ? "tx-overridden" : ""} cp-${item.match.confidence}`}
              >
                <td className="tx-check">
                  <button
                    className="tx-row__check ghost"
                    onClick={(e) => onToggle(item.transactionId, e)}
                    title={
                      isSelected
                        ? "Seçimi kaldır (Shift+click: range seç, Ctrl+Shift: range kaldır)"
                        : "Seç (Shift+click: range seç, Ctrl+Shift: range kaldır)"
                    }
                    aria-label={isSelected ? "Seçimi kaldır" : "Seç"}
                  >
                    {isSelected ? (
                      <CheckSquare size={11} color="var(--accent)" />
                    ) : (
                      <Square size={11} color="var(--text-2)" />
                    )}
                  </button>
                </td>
                <td className="tx-id" title={it?.phone ? `Telefon: ${it.phone}` : undefined}>
                  #{item.transactionId}
                </td>
                <td className="tx-kw" title={it?.keyword1 ?? ""}>
                  {it?.keyword1?.slice(0, 24) ?? "—"}
                </td>
                <td className="tx-kw" title={it?.keyword2 ?? ""}>
                  {it?.keyword2?.slice(0, 24) ?? "—"}
                </td>
                {showMsgContent && (
                  <td className="tx-msg" title={it?.msgContent ?? ""}>
                    {(searching ? it?.msgContent : it?.msgContent?.slice(0, 80)) ?? "—"}
                  </td>
                )}
                <td className="tx-matched">
                  <MatchedKeyword found={found} text={guessed || isCodec ? "" : item.match.keywordGroup} />
                </td>
                <td className="tx-conf">
                  {isTxOverridden ? <span className="tx-origin">Sen seçtin</span> : (
                    <span className={`tx-origin ${item.match.confidence}`} title={item.match.reasoning}>
                      {CONFIDENCE_LABEL[item.match.confidence]}
                      {item.match.suggestionSource === "model" && <small>Model önerisi</small>}
                      {item.match.suggestionSource === "memory" && <small>Hafızadan</small>}
                    </span>
                  )}
                </td>
                <td className="tx-firm-picker">
                  <button className="ghost sm" onClick={() => onPickFirm(item.transactionId)}>Değiştir</button>
                  {!isCodec && <button className="ghost sm" title="Codec'e ata, ücretlendirme yapılmaz"
                    aria-label="Codec'e ata" onClick={() => onCodec(item.transactionId)}>Codec</button>}
                </td>
                <td className="tx-actions" style={{ position: "relative" }}>
                  <button
                    className="icon"
                    onClick={() => onCopy(item.transactionId)}
                    title="İşlem numarasını kopyala"
                    aria-label="İşlem numarasını kopyala"
                  >
                    <Copy size={14} />
                  </button>
                  <button
                    className="icon"
                    onClick={() => setPopoverTxId(popoverTxId === item.transactionId ? null : item.transactionId)}
                    title="Bu kelimeyi içeren bütün mesajlar için kural ekle"
                    aria-label="Kelime kuralı ekle"
                  >
                    <BookPlus size={14} />
                  </button>
                  <button
                    className="icon"
                    onClick={() => onRemove(item.transactionId)}
                    title="Listeden kaldır, ücretlendirme yapılmaz"
                    aria-label="Listeden kaldır"
                  >
                    <X size={14} />
                  </button>
                  {popoverTxId === item.transactionId && (
                    <AddRuleInlinePopover
                      transactionId={item.transactionId}
                      matchedValue={item.match.matchedValue}
                      suggestedAccountName={item.match.suggestedAccountName}
                      suggestedAccountEuId={item.match.suggestedAccountEuId}
                      customers={customers}
                      onSaved={(r) =>
                        toast.push(
                          `Kural eklendi: "${r.keywords.join(", ")}" → ${r.accountName}`,
                          "success",
                        )
                      }
                      onClose={() => setPopoverTxId(null)}
                    />
                  )}
                </td>
              </tr>
            );
          })}</RowChunk>)}
      </table></div>}

    </section>
  );
}

/** The keyword, plus the text as it was typed when the spelling differs. */
function MatchedKeyword({ found, text }: { found: FoundKeyword | null; text: string }) {
  if (found) return <><strong>{found.keyword}</strong>{found.typed && <small>yazılan: {found.typed}</small>}</>;
  return text ? <span>{text.toLocaleUpperCase("tr-TR")}</span>
    : <span className="muted" title="Metinde bu firmanın bir keyword'ü açıkça geçmiyor">Net keyword yok</span>;
}

/**
 * Skeleton placeholder rendered while `buildKeywordRows` is deferred
 * across RAFs. Visual contract: matches the look of `.review-table`
 * border/radius so the layout doesn't jump when real rows replace the
 * bars. Pure presentational — receives only a hint for the human-
 * readable count (skeleton bars themselves are static, so render cost
 * is O(1) regardless of `matchesHint`).
 */
function ReviewSkeleton({
  matchesHint,
}: {
  matchesHint: number;
}) {
  // Static layout — 6 placeholder "section" headers + rows. Skeletons
  // are CSS-only shimmer bars, no JSX nodes scale with `matchesHint`,
  // so we intentionally don't enumerate per-row.
  const sectionCount = 6;
  const hintText = `Veriler hazırlanıyor (${matchesHint.toLocaleString("tr-TR")} kayıt)…`;
  return (
    <>
      <div
        className="review-skeleton"
        role="status"
        aria-live="polite"
        aria-label={hintText.replace("…", "")}
      >
        {Array.from({ length: sectionCount }).map((_, i) => (
          <div key={i} style={{ borderBottom: i < sectionCount - 1 ? "1px solid var(--border)" : "none" }}>
            <div className="review-skeleton__bar review-skeleton__bar--title" />
            <div className="review-skeleton__bar review-skeleton__bar--row" />
            <div className="review-skeleton__bar review-skeleton__bar--row is-mid" />
            <div className="review-skeleton__bar review-skeleton__bar--row is-short" />
          </div>
        ))}
      </div>
      <div className="review-skeleton__hint">
        <span className="spin" aria-hidden="true" />
        {hintText}
      </div>
    </>
  );
}
