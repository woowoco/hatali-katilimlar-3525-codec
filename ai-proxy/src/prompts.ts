import type {
  Customer,
  ItemMatch,
  KeywordOverride,
  MatchField,
  UnmatchedItem,
} from "./types.js";
import { CODEC_ACCOUNT_EU_ID, CODEC_ACCOUNT_NAME } from "./types.js";

/**
 * Per-call batch size. Tuned empirically against MiniMax-M3 with the
 * current customer-list + item-row schema:
 *   n=1   →  ~3s
 *   n=5   →  ~7s
 *   n=10  → ~16s
 *   n=25  → ~21s
 *   n=50  → ~25-45s (parallel: ~30-50s with 16 workers)
 *   n=100 → 60-90s with 16 workers; max_tokens=16000 starts cutting off
 * 50 is the sweet spot: it keeps each batch comfortably inside the 90s
 * per-call timeout, has plenty of headroom under the 16k max_tokens cap,
 * and at 16-way concurrency puts a full 3000-item run through the API
 * in roughly 5-7 minutes (instead of the 50+ minutes the 25-batch path
 * used to take).
 */
const BATCH_SIZE = 50;

/** Split items into ≤50-sized batches. */
export function chunkItems<T>(items: T[], size = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Build the system prompt. Same across batches — only the user-prompt (items)
 * changes per call.
 *
 * Role: keyword-table builder. The AI's output is consumed by a UI that
 * shows one row per unique keyword cluster, so the AI MUST emit
 * `keywordGroup` values that cluster together, and a `suggestedAccountEuId`
 * that the user can override per row.
 */
export function buildSystemPrompt(): string {
  return [
    "You are a routing assistant for a Turkish premium-SMS short-code service (short code 3525).",
    "",
    "Context:",
    "- Subscribers send SMS messages to short code 3525 with two keyword fields (keyword1, keyword2) plus optional body text (msgContent).",
    "- The system already matched most messages to a paying customer (firm). The ones that DID NOT match are listed below — they need to be charged manually to the correct firm.",
    "- You will be given a customer catalog as numbered entries (1., 2., 3., …). Each entry has a firm name; the index number is the identifier you emit as `suggestedAccountEuId`. The proxy will translate the index back to the real account id before charging, so you MUST use the integer index from the list — do NOT invent or repeat UUIDs.",
    "- If NO customer in the list is a good match for a transaction, set `suggestedAccountEuId` to JSON null (not the string \"null\", not 0). The UI will list those under 'Codec'e ücretlendir' so a human can charge them manually to the system Codec account.",
    "- READ-ONLY: you are only classifying transactions. You must NEVER trigger charging, NEVER suggest bulk auto-charges, NEVER decide that any group should be auto-billed. The human operator opens each row manually and clicks 'Tümünü ücretlendir' or 'Seçili' to charge — your job ends at producing the keyword-table suggestions.",
    "",
    "Your task — for EACH item, emit exactly ONE annotation:",
    "1. matchedField: which of the three fields (keyword1 | keyword2 | msgContent) carries the dominant signal. See the 'Three-field weighing' rule below — do NOT default to keyword1.",
    "2. matchedValue: the literal substring/value you saw (echo the keyword text from the field you identified in matchedField).",
    "3. keywordGroup: a short, stable cluster slug in kebab-case ASCII, e.g. 'iptal-cancel', 'odeme-payment', 'wat-prefix', 'unknown'. Items that share the same keywordGroup will appear in the same row in the operator's table. Be CONSISTENT — items with the same intent MUST share the same keywordGroup.",
    "4. suggestedAccountEuId: best-matching customer's acntEuId, OR null if none fits well.",
    "5. suggestedAccountName: best-matching customer name (copy exact from list) OR null.",
    "6. confidence: 'high' (clear keyword/firm overlap), 'medium' (plausible), 'low' (guess).",
    "7. reasoning: one short Turkish sentence explaining which field carried the signal and why this firm.",
    "",
    "Three-field weighing (CRITICAL — this is the most common mistake):",
    "Each item has up to THREE independent text fields: keyword1, keyword2, msgContent.",
    "The DISTINGUISHING keyword — the one that actually picks the firm — may live in ANY of the three.",
    "Do NOT default to keyword1 just because it's first. A naive 'keyword1 wins' rule causes wrong-firm",
    "routings when keyword1 is a generic Turkish verb that appears across many intents.",
    "",
    "Examples of the failure mode:",
    "  - keyword1='IPTAL', keyword2='AKTIFBANK'    → 'AKTIFBANK' is the firm marker. 'IPTAL' is generic.",
    "  - keyword1='IPTAL', keyword2='GARANTI'       → 'GARANTI' is the firm marker. 'IPTAL' is generic.",
    "  - keyword1='EVET',   keyword2='IPTAL'        → if a row already exists for 'EVET', the SECOND",
    "                                               keyword (here 'IPTAL') may carry the actual intent",
    "                                               (e.g. cancel flow for a specific firm).",
    "  - keyword1='IPTAL', msgContent='AKTIFBANK IPTAL ONAY' → 'AKTIFBANK' in msgContent dominates.",
    "  - keyword1='IPTAL', keyword2='IPTAL', msgContent='AKTIFBANK' → 'AKTIFBANK' in msgContent dominates.",
    "",
    "Decision rule: pick the field whose value NARROWS DOWN the firm the most. If keyword1 looks",
    "generic (a common verb like IPTAL/EVET/ODEME/HAYIR, a single-character or punctuation value),",
    "the distinguishing signal is probably in keyword2 or msgContent. Read all three before deciding.",
    "Use matchedValue to echo the LITERAL text from the chosen field (so the operator can see what",
    "the AI latched onto when reviewing).",
    "",
    "Strict rules:",
    "- Cover EVERY input item exactly once. Missing items = a hard error.",
    "- DO NOT invent transactionIds — only echo ones from the input list.",
    "- DO NOT invent accountEuIds. Emit the INTEGER INDEX from the customer list above (1-based) as `suggestedAccountEuId`. Never invent UUIDs — the proxy translates your integer back to the real account id, and only valid indices are accepted.",
    "- keywordGroup must be ASCII kebab-case (a-z, 0-9, '-'). NO Turkish characters, NO spaces.",
    "- Be conservative with 'high' confidence. An operator must agree.",
    "- For garbage/system messages (e.g. keyword1 = '.', random punctuation), still emit a record but use keywordGroup='unknown' and suggestedAccountEuId=null.",
    "- matchedField must reflect the field that ACTUALLY carried the distinguishing signal — not the",
    "  first non-empty one. The operator relies on this column to spot wrong routings.",
  ].join("\n");
}

/** Build the user message: customer list + this batch's items. */
export type CandidateScope = ReadonlyMap<number, ReadonlySet<string>>;

/** Keep original catalog indices stable. Records with weak or conflicting
 * evidence keep access to the complete catalog.
 */
export function scopeCandidates(items: UnmatchedItem[], customers: Customer[], rules: KeywordOverride[]): CandidateScope {
  const evidence = buildEvidenceIndex(customers, rules);
  const scoped = new Map<number, ReadonlySet<string>>();
  for (const item of items) {
    const { ids, hit, stale } = evidence(item);
    if (!stale && hit && ids.size === 1) scoped.set(item.transactionId, ids);
  }
  return scoped;
}

export function planBatches(items: UnmatchedItem[], customers: Customer[], rules: KeywordOverride[]): UnmatchedItem[][] {
  const scope = scopeCandidates(items, customers, rules);
  if (!scope.size || scope.size === items.length) return chunkItems(items);
  const narrow = items.filter(item => scope.has(item.transactionId));
  const wide = items.filter(item => !scope.has(item.transactionId));
  const narrowBatches = chunkItems(narrow);
  const wideBatches = chunkItems(wide);
  if (narrowBatches.length + wideBatches.length <= Math.ceil(items.length / BATCH_SIZE)) {
    return [...narrowBatches, ...wideBatches];
  }
  // Fill the last wide batch with the small remainder to keep call count flat.
  return [...narrowBatches.slice(0, -1), ...chunkItems([...wide, ...narrowBatches.at(-1)!])];
}

export function buildUserPrompt(
  customers: Customer[],
  items: UnmatchedItem[],
  overrides: KeywordOverride[] = [],
  scope?: CandidateScope,
): string {
  // Customer lines use 1-based integer indices instead of the 36-char
  // UUID. The LLM echoes the index as `suggestedAccountEuId`; the proxy
  // translates it back to the real UUID via `withResolvedCustomerIds`
  // before returning the match to the extension. Saves ~13 tokens per
  // customer per call — at 627 customers × 15 batches that's ~120k
  // input tokens per run.
  const compact = items.length > 0 && scope?.size === items.length;
  const included = compact ? new Set([...scope.values()].flatMap(ids => [...ids])) : undefined;
  const catalog = customers.map((customer, i) => ({ ...customer, index: i + 1 }));
  const indices = new Map(catalog.map(c => [c.acntEuId, c.index]));
  const customerLines = catalog.filter(c => !included || included.has(c.acntEuId))
    .map(c => `${c.index}. name=${c.name}`);
  const itemLines = items.map(it => {
    const ids = scope?.get(it.transactionId);
    const fields = JSON.stringify({ kw1: it.keyword1, kw2: it.keyword2, body: it.msgContent });
    return `tx=${it.transactionId} | ${fields}${ids ? " | candidates=" + [...ids].map(id => indices.get(id)).join(",") : ""}`;
  });
  const sections = [
    `=== CUSTOMERS (${customerLines.length}) — emit the numbered catalog reference ===`,
    customerLines.join("\\n"),
    "Only choose indices listed for the transaction when candidates are specified. An unlisted index will be rejected.",
    "",
  ];

  // Filter out rules with no keywords here so the header count matches
  // the rules actually rendered in the fenced block. Empty-keyword rules
  // are bare firm names with no signals for the AI; including them in
  // the header (without rendering) confuses the operator reviewing the
  // prompt in the dev console.
  const usableOverrides = overrides.filter((o) =>
    o.keywords.some((k) => k.trim()),
  );
  if (usableOverrides.length > 0) {
    sections.push(
      `=== OVERRIDES (${usableOverrides.length}) — operator-maintained routing rules ===`,
      buildOverrideFragment(usableOverrides, customers),
      "",
    );
  }

  sections.push(
    `=== ITEMS (${items.length}) ===`,
    itemLines.join("\n"),
    "",
    "Now call the item_annotations tool. Cover every transactionId exactly once. Do not skip any.",
  );

  return sections.join("\n");
}

/**
 * Render the override list as a fenced JSON block the AI can follow.
 * Empty list (or list whose every rule has empty keywords) → "" so the
 * caller can skip injection entirely — matching the previous contract
 * at `prompts.ts` `if (overrides.length > 0)` upstream.
 *
 * Wire format (see `docs/OVERRIDES-JSON-FORMAT.md` for rationale):
 *
 *   ```json
 *   { "rules": [ { accountName, acntEuId, keywords, matchMode, notes,
 *                  resolvedFromCustomerList, warning? }, … ] }
 *   ```
 *
 *   - `acntEuId` is emitted as the INTEGER INDEX from the customer
 *     list passed to `buildUserPrompt` (1-based), or `null` when the
 *     rule's UUID does not resolve. This mirrors the existing pattern
 *     for `suggestedAccountEuId`: the LLM emits an integer index, the
 *     proxy translates it back via `resolveCustomerIndexToEuId`. Rules
 *     with `acntEuId === null` become suggestions with `null` and
 *     land in the Codec fallback bucket in the extension UI.
 *   - `warning` is set ONLY when the firm is missing from the customer
 *     list. We do NOT bake the warning into `accountName` (the previous
 *     " (müşteri listesinde yok)" suffix made the value dirty for
 *     downstream prompt-output comparison).
 *   - `resolvedFromCustomerList` is a flat boolean the LLM and our
 *     regression tests can use without parsing prose.
 *   - Rules whose `keywords` array is entirely empty are dropped
 *     outright — matches the previous behaviour and prevents the AI
 *     from seeing bare firm names as "always-route" rows.
 *
 * CRITICAL CONTRACT (preserved verbatim from the previous text-format
 * fragment): the AI NEVER auto-charges. It only emits
 * `suggestedAccountEuId` / `suggestedAccountName` suggestions; the
 * operator manually reviews and clicks "Ücretlendir". Override rules
 * steer suggestions; they never trigger a charge by themselves. See
 * `docs/SAFETY-CONTRACT.md` §1 — "AI is read-only".
 */
function buildOverrideFragment(
  overrides: KeywordOverride[],
  customers: Customer[],
): string {
  // Drop rules with no keywords at all — they would just be a "FİRMA"
  // row with no signals for the AI.
  const usable = overrides.filter((o) =>
    o.keywords.some((k) => k.trim()),
  );
  if (usable.length === 0) return "";

  // Build the 1-based index → UUID lookup once. We use a case-
  // insensitive name match because the operator-typed accountName may
  // differ from the canonical customer name in whitespace/casing.
  const norm = (s: string) => s.trim().toLowerCase();
  const customerIndexByName = new Map<string, number>();
  customers.forEach((c, i) => {
    const key = norm(c.name);
    customerIndexByName.set(key, customerIndexByName.has(key) ? 0 : i + 1);
  });

  const rules: Record<string, unknown>[] = usable.map((ov) => {
    const idx = customerIndexByName.get(norm(ov.accountName));
    const resolved = idx !== undefined && idx > 0;
    // Resolve UUID → integer index only when the rule's stored UUID
    // matches the canonical UUID we have on file for that customer.
    // A null UUID on the rule side is fine (operator may have added
    // the firm by name only); we still try the name match above.
    let emittedEuId: number | null = null;
    if (resolved && idx !== undefined) {
      const canonical = customers[idx - 1]?.acntEuId;
      if (ov.acntEuId == null || ov.acntEuId === "" || ov.acntEuId === canonical) {
        emittedEuId = idx;
      } else {
        // UUID in storage doesn't match the customer's current UUID.
        // Treat as "not in list" so the AI doesn't suggest a stale id.
        emittedEuId = null;
      }
    }
    const entry: Record<string, unknown> = {
      accountName: ov.accountName,
      acntEuId: emittedEuId,
      keywords: ov.keywords.map((k) => k.trim()).filter(Boolean),
      matchMode: ov.matchMode === "exact" ? "exact" : "contains",
      notes: (ov.notes ?? "").trim(),
      resolvedFromCustomerList: resolved && emittedEuId !== null,
    };
    if (!resolved || emittedEuId === null) {
      entry.warning =
        "müşteri listesinde yok — yine de öner, chargeOnce throw eder";
    }
    return entry;
  });

  // Hand-roll the JSON output: stable key ordering, no `undefined`
  // values, and 2-space indentation that matches the rest of the
  // prompt's readability. `JSON.stringify` with a replacer handles
  // the trailing-comma issue for omitted keys naturally.
  const ruleJson = rules
    .map((r) => JSON.stringify(r, null, 2).split("\n").map((l, i) => (i === 0 ? l : "  " + l)).join("\n"))
    .join(",\n");

  const header =
    "These are SUGGESTIONS the operator reviews manually — the AI NEVER auto-charges.\n" +
    "A rule's `keywords` are matched (per `matchMode`) against the LITERAL contents " +
    "of an item's keyword1, keyword2, or msgContent fields. If matched, the AI must " +
    "emit `suggestedAccountName` equal to the rule's `accountName` and " +
    "`suggestedAccountEuId` equal to the integer INDEX of that firm in the customer " +
    "list above (or `null` if `acntEuId === null`).\n";

  const footer =
    "\n`matchMode` semantics:\n" +
    "  - \"contains\" — case-insensitive substring match against keyword1/keyword2/msgContent\n" +
    "  - \"exact\"    — case-insensitive whole-field equality after trim (the entire\n" +
    "                 value of the matched field must equal one of `keywords`)\n" +
    "\n" +
    "`acntEuId` field: the INTEGER INDEX from the customer list above (1-based),\n" +
    "or `null` if the firm is not in the customer list. The proxy translates the\n" +
    "integer back to the real UUID before charging.";

  return header + "\n```json\n{\n  \"rules\": [\n" + ruleJson + "\n  ]\n}\n```\n" + footer;
}

// --- Tool schema for structured output ----------------------------------------

export const ITEM_ANNOTATIONS_TOOL = {
  name: "item_annotations",
  description:
    "Emit per-item annotations: which keyword field matched, what value, the keyword group, and the suggested firm.",
  input_schema: {
    type: "object",
    properties: {
      matches: {
        type: "array",
        description: "One annotation per input item. Order does not matter.",
        items: {
          type: "object",
          properties: {
            transactionId: { type: "integer" },
            matchedField: {
              type: "string",
              enum: ["keyword1", "keyword2", "msgContent"],
            },
            matchedValue: { type: "string" },
            keywordGroup: {
              type: "string",
              description:
                "ASCII kebab-case cluster name. Same intent = same name across the whole batch.",
            },
            suggestedAccountEuId: {
              type: ["integer", "null"],
              description:
                "Best-matching customer's INDEX from the customer list above (1-based, integer). The proxy translates this back to the real account id before charging. JSON null if no customer fits — not 0 and not the string \"null\".",
            },
            suggestedAccountName: {
              type: "string",
              description: "Best-matching customer name, or null.",
            },
            confidence: {
              type: "string",
              enum: ["high", "medium", "low"],
            },
            reasoning: { type: "string", description: "Short Turkish sentence." },
          },
          required: [
            "transactionId",
            "matchedField",
            "matchedValue",
            "keywordGroup",
            "suggestedAccountEuId",
            "suggestedAccountName",
            "confidence",
            "reasoning",
          ],
        },
      },
    },
    required: ["matches"],
  },
} as const;

const VALID_MATCH_FIELDS: ReadonlySet<MatchField> = new Set([
  "keyword1",
  "keyword2",
  "msgContent",
]);

/**
 * Result of validating the LLM's tool-call payload against the input items.
 *
 * The function is intentionally PARTIAL-tolerant (since 2026-08-28) — one
 * malformed row no longer nukes the whole batch. The previous all-or-nothing
 * behaviour silently discarded 50 records when a single non-integer txId
 * arrived, which the operator flagged as a top complaint. The caller decides
 * what to do with `missing` and `invalid` — `runOneBatch` issues a cheap
 * repair call for ≤5 missing items and synthesises Codec-fallback
 * placeholders for >5 (so the operator still sees the records).
 */
export interface ValidateResult {
  /** Successfully normalised matches, one per input transactionId. */
  cleaned: ItemMatch[];
  /** Input transactionIds that the LLM did not cover (length 0..items.length). */
  missing: number[];
  /** Raw records dropped for non-integer / unknown / duplicate transactionId. */
  invalid: unknown[];
}

/**
 * Validate the LLM's tool-call payload against the input items. Returns
 * `{cleaned, missing, invalid}`; never throws on a single bad row.
 *
 * - For each input record, drop into `invalid[]` on non-integer / unknown /
 *   duplicate txId (logged to console.warn so the operator can see the drop).
 * - After the loop, `missing` is the set of input txIds absent from `cleaned`.
 * - Auto-promotes 'no firm' cases (`suggestedAccountEuId === null`) so the
 *   UI renders them under "Codec'e ücretlendir".
 */
function buildEvidenceIndex(customers: Customer[], rules: KeywordOverride[]) {
  const names = new Map<string, Customer[]>();
  const normalize = (s: string) => s.toLocaleLowerCase("tr-TR").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const generic = /^(iptal|ıptal|evet|hayır|hayir|ödeme|odeme|onay|ret)$/iu;
  const fold = (term: string) => term.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
  const aliasesByToken = new Map<string, { id: string; term: string }[]>();
  const foldedAliases = new Map<string, Map<string, Set<string>>>();
  const compactAliases = new Map<string, Set<string>>();
  const cancellationAccounts = new Map<string, Set<string>>();
  for (const customer of customers) {
    const key = customer.name.trim().toLowerCase();
    names.set(key, [...(names.get(key) ?? []), customer]);
    const aliases = customer.name.split(/\s+----\s+/);
    const code = fold(normalize(aliases[0])).replaceAll(" ", "");
    const cancellation = /^([a-z]{2,})iptal$/.exec(code);
    if (cancellation) {
      const prefix = cancellation[1];
      const ids = cancellationAccounts.get(prefix) ?? new Set<string>();
      ids.add(customer.acntEuId);
      cancellationAccounts.set(prefix, ids);
    }
    for (const alias of aliases) {
      const term = normalize(alias);
      if (term.length <= 1 || generic.test(term)) continue;
      const token = term.split(" ", 1)[0];
      const entries = aliasesByToken.get(token) ?? [];
      entries.push({ id: customer.acntEuId, term });
      aliasesByToken.set(token, entries);
      const folded = fold(term);
      if (folded.length < 4) continue;
      const first = folded.split(" ", 1)[0];
      const byTerm = foldedAliases.get(first) ?? new Map<string, Set<string>>();
      const ids = byTerm.get(folded) ?? new Set<string>();
      ids.add(customer.acntEuId);
      byTerm.set(folded, ids);
      foldedAliases.set(first, byTerm);
      const compact = folded.replaceAll(" ", "");
      if (compact.length >= 6) {
        const compactIds = compactAliases.get(compact) ?? new Set<string>();
        compactIds.add(customer.acntEuId);
        compactAliases.set(compact, compactIds);
      }
    }
  }
  const prepared = rules.map(rule => {
    const firms = names.get(rule.accountName.trim().toLowerCase()) ?? [];
    const firm = firms.length === 1 ? firms[0] : undefined;
    return { rule, id: firm && (!rule.acntEuId || rule.acntEuId === firm.acntEuId) ? firm.acntEuId : null };
  });
  return (item: UnmatchedItem) => {
    const hits: { id: string; field: MatchField; term: string; strong: boolean; folded?: boolean; modelOnly?: boolean; compound?: boolean }[] = [];
    let stale = false;
    // Opt-out catalog codes can arrive as a brand and an action in two fields.
    // Only accept a leading 0 as O in that brand slot and with a catalog-backed action.
    const marker = fold(normalize(item.keyword1 ?? ""));
    const action = fold(normalize(item.keyword2 ?? ""));
    if (/^[a-z]{2,}$|^0[a-z]+$/.test(marker) && (action === "iptal" || action === "ipta")) {
      const brand = marker.replace(/^0/, "o");
      for (const id of cancellationAccounts.get(brand) ?? []) {
        hits.push({ id, field: "keyword1", term: marker, strong: true, compound: true, folded: true });
      }
    }
    for (const field of ["keyword1", "keyword2", "msgContent"] as const) {
      const raw = item[field] ?? "";
      if (!raw.trim()) continue;
      const normalized = normalize(raw);
      const tokens = " " + normalized + " ";
      for (const token of new Set(normalized.split(" "))) {
        for (const { id, term } of aliasesByToken.get(token) ?? []) {
          if (tokens.includes(" " + term + " ")) hits.push({ id, field, term, strong: true });
        }
      }
      const exactTerms = new Set(hits.filter(hit => hit.field === field).map(hit => fold(hit.term)));
      const folded = fold(normalized);
      const padded = " " + folded + " ";
      for (const token of new Set(folded.split(" "))) {
        for (const [term, ids] of foldedAliases.get(token) ?? []) {
          if (exactTerms.has(term) || !padded.includes(" " + term + " ")) continue;
          for (const id of ids) hits.push({ id, field, term, strong: ids.size === 1, folded: true });
        }
      }
      // Joined or separated tokens are weaker evidence. A model may confirm
      // a catalog hit with a literal quote; the local pass leaves it pending.
      const tokensToJoin = new Set([folded.replaceAll(" ", ""), ...folded.split(" ")]);
      for (const term of tokensToJoin) {
        const ids = compactAliases.get(term);
        if (!ids || hits.some(hit => hit.field === field && fold(hit.term).replaceAll(" ", "") === term)) continue;
        for (const id of ids) hits.push({ id, field, term, strong: false, modelOnly: ids.size === 1 });
      }
      const text = raw.toLowerCase();
      for (const { rule, id } of prepared) {
        for (const word of rule.keywords) {
          const kw = word.trim().toLowerCase();
          if (!kw) continue;
          if (rule.matchMode === "exact" ? text.trim() !== kw : !text.includes(kw)) continue;
          if (!id) stale = true;
          else hits.push({ id, field, term: generic.test(kw) ? "" : normalize(word), strong: rule.matchMode === "exact" || tokens.includes(" " + normalize(word) + " ") });
        }
      }
    }
    return {
      ids: new Set(hits.map(h => h.id)), stale,
      hit: hits.find(h => h.term && h.strong), hits,
      supports(id: string, field: MatchField, quote: string) {
        const normalizedQuote = normalize(quote);
        return hits.some(h => {
          if (h.id !== id || h.field !== field || !h.term) return false;
          if (h.modelOnly) return fold(normalizedQuote).replaceAll(" ", "") === h.term;
          return h.strong && (" " + (h.folded ? fold(normalizedQuote) : normalizedQuote) + " ").includes(" " + h.term + " ");
        });
      },
    };
  };
}

export const LOOKUP_EVIDENCE_TOOL = {
  name: "lookup_firm_evidence",
  description: "Return catalog and rule evidence for up to five difficult transactions in the current batch.",
  input_schema: {
    type: "object" as const,
    properties: { transactionIds: { type: "array", maxItems: 5, items: { type: "integer" } } },
    required: ["transactionIds"],
    additionalProperties: false,
  },
};

export function lookupFirmEvidence(input: unknown, items: UnmatchedItem[], customers: Customer[], rules: KeywordOverride[]) {
  const requested = (input as { transactionIds?: unknown } | null)?.transactionIds;
  const byId = new Map(items.map(item => [item.transactionId, item]));
  if (!Array.isArray(requested) || !requested.length || requested.length > 5 ||
      requested.some(id => !Number.isSafeInteger(id) || !byId.has(id))) {
    return { error: "Supply up to five transaction IDs from this batch." };
  }
  const evidence = buildEvidenceIndex(customers, rules);
  const indices = new Map(customers.map((c, i) => [c.acntEuId, i + 1]));
  return [...new Set<number>(requested)].map(transactionId => {
    const { hits, stale } = evidence(byId.get(transactionId)!);
    return { transactionId, stale, hits: hits.slice(0, 12).map(hit => ({
      candidate: indices.get(hit.id), field: hit.field, term: hit.term, strong: hit.strong, compound: hit.compound,
    })) };
  });
}

export function classifyLocally(items: UnmatchedItem[], customers: Customer[], rules: KeywordOverride[]): ItemMatch[] {
  const evidence = buildEvidenceIndex(customers, rules);
  const byId = new Map(customers.map(c => [c.acntEuId, c]));
  return items.map(item => {
    const { ids, hit, stale } = evidence(item);
    const firm = !stale && ids.size === 1 && hit ? byId.get(hit.id) : undefined;
    const field = hit?.field ?? "keyword1";
    return {
      transactionId: item.transactionId, matchedField: field, matchedValue: hit ? item[field] : "",
      suggestedAccountEuId: firm?.acntEuId ?? null, suggestedAccountName: firm?.name ?? null,
      reviewStatus: firm ? "suggested" : ids.size > 1 ? "conflict" : "incomplete",
      keywordGroup: normalizeGroup(hit?.term), confidence: firm ? "high" : "low",
      reasoning: firm ? (hit?.compound
        ? "İki anahtar kelime birlikte tekil iptal hesabına uyuyor."
        : "Tek firmaya ait katalog veya kural kanıtı bulundu.") :
        stale ? "Kural güncel katalogda doğrulanamadı." : ids.size > 1 ? "Birden fazla firma kanıtı var." : "Yerel kanıt yetersiz.",
    };
  });
}

export function validateMatches(
  raw: readonly unknown[],
  items: UnmatchedItem[],
  customers: Customer[] = [],
  overrides: KeywordOverride[] = [],
  scope?: CandidateScope,
): ValidateResult {
  const inputById = new Map(items.map(i => [i.transactionId, i]));
  const byUuid = new Map(customers.map(c => [c.acntEuId, c]));
  const evidence = buildEvidenceIndex(customers, overrides);
  const seen = new Set<number>();
  const cleaned: ItemMatch[] = [];
  const invalid: unknown[] = [];

  for (const candidate of raw) {
    const m = candidate as Partial<ItemMatch>;
    const tx = m?.transactionId;

    if (!Number.isInteger(tx)) {
      console.warn(
        `[validateMatches] dropping match with non-integer transactionId (${JSON.stringify(tx)})`,
      );
      invalid.push(candidate);
      continue;
    }
    if (!inputById.has(tx as number)) {
      console.warn(
        `[validateMatches] dropping match referencing unknown transactionId ${tx}`,
      );
      invalid.push(candidate);
      continue;
    }
    if (seen.has(tx as number)) {
      console.warn(
        `[validateMatches] dropping duplicate match for transactionId ${tx}`,
      );
      invalid.push(candidate);
      continue;
    }
    seen.add(tx as number);

    const matchedField: MatchField = VALID_MATCH_FIELDS.has(m.matchedField as MatchField)
      ? (m.matchedField as MatchField)
      : "keyword1";

    // The LLM emits the integer INDEX from the customer list (1-based),
    // not a UUID. Resolve it back to the real account id here so the
    // extension sees the wire shape (`string | null`) it expects.
    const resolvedEuId = resolveCustomerIndexToEuId(
      m.suggestedAccountEuId,
      customers,
    );

    const item = inputById.get(tx as number)!;
    const value = typeof m.matchedValue === "string" ? m.matchedValue : "";
    const cited = value.trim() !== "" && (item[matchedField] ?? "").includes(value);
    const signals = evidence(item);
    const firm = resolvedEuId ? byUuid.get(resolvedEuId) : undefined;
    let reviewStatus: ItemMatch["reviewStatus"] = "suggested";
    let reason = typeof m.reasoning === "string" ? m.reasoning : "";
    if ((!firm && m.suggestedAccountEuId !== null) || !customers.length || signals.stale ||
        !VALID_MATCH_FIELDS.has(m.matchedField as MatchField) ||
        (!cited && !firm && [item.keyword1, item.keyword2, item.msgContent].some(s => s?.trim())) ||
        !["low", "medium", "high"].includes(m.confidence ?? "") || typeof m.keywordGroup !== "string") {
      reviewStatus = "incomplete";
      reason = "Firma kataloğu, kural veya model yanıtı doğrulanamadı.";
    } else if ((firm && scope?.has(tx as number) && !scope.get(tx as number)?.has(firm.acntEuId)) || signals.ids.size > 1 || (firm && (!cited || !signals.supports(firm.acntEuId, matchedField, value))) ||
        (!firm && (signals.ids.size > 0 || sanitizeAccountName(m.suggestedAccountName)))) {
      reviewStatus = "conflict";
      reason = "Firma ve alan kanıtı tek bir doğrulanmış öneride birleşmedi.";
    } else if (!firm) {
      reviewStatus = "unmatched";
    }
    cleaned.push({
      reviewStatus,
      transactionId: tx as number,
      matchedField,
      matchedValue: value,
      keywordGroup: normalizeGroup(m.keywordGroup),
      suggestedAccountEuId: resolvedEuId,
      suggestedAccountName: firm?.name ?? null,
      confidence: m.confidence ?? "low",
      reasoning: reason,
    });
  }

  const missing = items
    .filter((i) => !seen.has(i.transactionId))
    .map((i) => i.transactionId);

  if (missing.length > 0) {
    console.warn(
      `[validateMatches] ${missing.length} transactionIds were not covered ` +
        `(e.g. ${missing.slice(0, 5).join(", ")})`,
    );
  }

  return { cleaned, missing, invalid };
}

/**
 * Translate the LLM's integer customer index back to the real UUID.
 * Tolerates literal-string `"null"`, whitespace strings, and out-of-
 * range / non-integer values — anything we can't translate becomes
 * null, which lands the record in the Codec fallback bucket in the
 * extension (per `docs/SAFETY-CONTRACT.md`).
 */
function resolveCustomerIndexToEuId(
  raw: unknown,
  customers: Customer[],
): string | null {
  if (raw == null) return null;
  if (typeof raw === "number") {
    if (!Number.isInteger(raw)) return null;
    return lookupCustomer(raw, customers);
  }
  if (typeof raw === "string") {
    // Reuse the existing schema-tolerance helper to coerce literal
    // "null" / whitespace / empty strings — anything left after that is
    // either a bare numeric index ("3") or garbage. Garbage → null.
    const cleaned = sanitizeAccountEuId(raw);
    if (cleaned == null) return null;
    const n = Number(cleaned);
    if (!Number.isInteger(n)) return null;
    return lookupCustomer(n, customers);
  }
  return null;
}

function lookupCustomer(idx: number, customers: Customer[]): string | null {
  if (idx < 1 || idx > customers.length) {
    console.warn(
      `[validateMatches] dropping customer index ${idx} (out of range 1..${customers.length}); routing to Codec`,
    );
    return null;
  }
  return customers[idx - 1].acntEuId ?? null;
}

function normalizeGroup(g: string | undefined): string {
  // NFKD splits accented characters so we can drop combining marks
  // (handles İ→i, ç→c, ü→u, ö→o, ş→s, ğ→g, etc.). Dotless 'ı' has no
  // NFKD decomposition so we replace it explicitly afterwards.
  const stripped = (g ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const lower = stripped.toLowerCase().replace(/ı/g, "i");
  return lower
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64) || "unknown";
}

/**
 * Coerce an `accountEuId`-shaped LLM response to either a clean UUID
 * string or JS null. The LLM has been seen to emit:
 *   - the JSON null literal            → keep as null (good)
 *   - the STRING "null"                → coerce to null (LLM misread the schema)
 *   - empty string / whitespace-only   → coerce to null
 *   - a string with surrounding spaces → trim
 *   - anything else                    → keep as-is (operator-side resolveFirm
 *                                       still re-validates with a stricter
 *                                       `sanitizeAccountEuId`)
 */
function sanitizeAccountEuId(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  if (trimmed === "" || trimmed === "null") return null;
  return trimmed;
}

/**
 * Same shape as `sanitizeAccountEuId` but for the human-readable firm
 * name. Empty strings / whitespace / literal "null" become null. The
 * downstream UI uses `?? "Codec"` as a fallback for display only.
 */
function sanitizeAccountName(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  if (trimmed === "" || trimmed === "null") return null;
  return trimmed;
}

// Re-export the fallback constants so callers can use them without diving into types.
export { CODEC_ACCOUNT_EU_ID, CODEC_ACCOUNT_NAME };
