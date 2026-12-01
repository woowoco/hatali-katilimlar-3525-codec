import { describe, expect, it } from "vitest";
import {
  classifyLocally,
  lookupFirmEvidence,
  planBatches,
  scopeCandidates,
  buildSystemPrompt,
  buildUserPrompt,
  chunkItems,
  validateMatches,
} from "../prompts.js";
import type { ItemMatch, UnmatchedItem } from "../types.js";

function makeItem(id: number, kw1 = "", kw2 = "", body = ""): UnmatchedItem {
  return {
    transactionId: id,
    phone: `555${String(id).padStart(7, "0")}`,
    keyword1: kw1,
    keyword2: kw2,
    msgContent: body,
    shortCode: "3525",
    msgDate: "2026-08-20T10:00:00",
    id: `${id}|20.08.2026 10:00:00`,
  };
}

describe("chunkItems", () => {
  it("returns one chunk for empty input", () => {
    expect(chunkItems([])).toEqual([]);
  });
  it("respects the default batch size", () => {
    // 450 items / BATCH_SIZE(50) = 9 chunks.
    const arr = Array.from({ length: 450 }, (_, i) => i);
    const chunks = chunkItems(arr);
    expect(chunks).toHaveLength(9);
    expect(chunks[0]).toHaveLength(50);
    expect(chunks[1]).toHaveLength(50);
    expect(chunks[8]).toHaveLength(50);
  });
  it("supports custom size", () => {
    const arr = Array.from({ length: 10 }, (_, i) => i);
    const chunks = chunkItems(arr, 3);
    expect(chunks).toEqual([[0, 1, 2], [3, 4, 5], [6, 7, 8], [9]]);
  });
});

describe("buildSystemPrompt / buildUserPrompt", () => {
  it("system prompt mentions keyword-group requirement", () => {
    expect(buildSystemPrompt()).toMatch(/keywordGroup/i);
    expect(buildSystemPrompt()).toMatch(/read-only/i);
    // Should explicitly forbid invented ids.
    expect(buildSystemPrompt()).toMatch(/invent transactionIds/i);
  });

  it("user prompt includes every input item's transactionId", () => {
    const items = [makeItem(101, "IPTAL"), makeItem(102, "ODEME"), makeItem(103)];
    const text = buildUserPrompt([], items);
    expect(text).toContain("tx=101");
    expect(text).toContain("tx=102");
    expect(text).toContain("tx=103");
  });
});

describe("validateMatches", () => {
  const items = [makeItem(1, "IPTAL"), makeItem(2, "ODEME"), makeItem(3)];
  // Two-firm customer list used by the int-ref roundtrip tests below.
  const customers = [
    { name: "Aktif Bank", acntEuId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" },
    { name: "Garanti",   acntEuId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" },
    { name: "Codec",     acntEuId: "00000000-0000-0000-0000-000000000000" },
  ];

  it("accepts a clean response covering every item", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "IPTAL",
        keywordGroup: "iptal",
        suggestedAccountEuId: "acc-1",
        suggestedAccountName: "Firm A",
        confidence: "high",
        reasoning: "iptal keyword",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "ODEME",
        keywordGroup: "odeme",
        suggestedAccountEuId: "acc-2",
        suggestedAccountName: "Firm B",
        confidence: "high",
        reasoning: "odeme keyword",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: ".",
        keywordGroup: "unknown",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "garbage",
      },
    ];
    const { cleaned } = validateMatches(raw, items);
    expect(cleaned).toHaveLength(3);
    expect(cleaned[2].suggestedAccountEuId).toBeNull();
  });

  it("translates integer customer indices back to real UUIDs", () => {
    const raw = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "IPTAL",
        keywordGroup: "iptal",
        suggestedAccountEuId: 1,            // → customers[0].acntEuId
        suggestedAccountName: "Aktif Bank",
        confidence: "high",
        reasoning: "",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "ODEME",
        keywordGroup: "odeme",
        suggestedAccountEuId: 2,            // → customers[1].acntEuId
        suggestedAccountName: "Garanti",
        confidence: "high",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: ".",
        keywordGroup: "unknown",
        suggestedAccountEuId: null,         // → Codec
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const { cleaned } = validateMatches(raw, items, customers);
    expect(cleaned[0].suggestedAccountEuId).toBe("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    expect(cleaned[1].suggestedAccountEuId).toBe("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
    expect(cleaned[2].suggestedAccountEuId).toBeNull();
  });

  it("routes out-of-range integer indices to Codec", () => {
    const raw = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "X",
        keywordGroup: "x",
        suggestedAccountEuId: 99,           // out of range
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "Y",
        keywordGroup: "y",
        suggestedAccountEuId: 0,            // 0 is not a valid 1-based index
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: "Z",
        keywordGroup: "z",
        suggestedAccountEuId: "2",          // numeric string is tolerated
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const { cleaned } = validateMatches(raw, items, customers);
    expect(cleaned[0].suggestedAccountEuId).toBeNull();
    expect(cleaned[1].suggestedAccountEuId).toBeNull();
    expect(cleaned[2].suggestedAccountEuId).toBe("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
  });

  it("returns missing txIds instead of throwing when coverage is incomplete", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "IPTAL",
        keywordGroup: "iptal",
        suggestedAccountEuId: "acc-1",
        suggestedAccountName: "Firm A",
        confidence: "high",
        reasoning: "",
      },
    ];
    const result = validateMatches(raw, items);
    expect(result.cleaned).toHaveLength(1);
    expect(result.cleaned[0].transactionId).toBe(1);
    expect(result.missing).toEqual([2, 3]);
    expect(result.invalid).toEqual([]);
  });

  it("isolates unknown transactionId into invalid[] instead of throwing", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 999,
        matchedField: "keyword1",
        matchedValue: "X",
        keywordGroup: "x",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const result = validateMatches(raw, items);
    expect(result.cleaned).toEqual([]);
    expect(result.invalid).toHaveLength(1);
    expect((result.invalid[0] as ItemMatch).transactionId).toBe(999);
    // Real items 1, 2, 3 are still missing — that surfaces via the
    // repair/synthesis path, not as a thrown error.
    expect(result.missing).toEqual([1, 2, 3]);
  });

  it("keeps the first occurrence of a duplicate txId and isolates the rest", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "X",
        keywordGroup: "x",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 1,
        matchedField: "keyword2",
        matchedValue: "Y",
        keywordGroup: "x",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const result = validateMatches(raw, items);
    expect(result.cleaned).toHaveLength(1);
    expect(result.cleaned[0].matchedField).toBe("keyword1");
    expect(result.invalid).toHaveLength(1);
    expect((result.invalid[0] as ItemMatch).matchedField).toBe("keyword2");
    expect(result.missing).toEqual([2, 3]);
  });

  it("normalizes Turkish characters in keywordGroup to ASCII kebab-case", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "IPTAL",
        keywordGroup: "İPTAL İptali",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "ODEME",
        keywordGroup: "Ödeme Geri Alma",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: ".",
        keywordGroup: "",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const { cleaned } = validateMatches(raw, items);
    expect(cleaned[0].keywordGroup).toBe("iptal-iptali");
    expect(cleaned[1].keywordGroup).toBe("odeme-geri-alma");
    expect(cleaned[2].keywordGroup).toBe("unknown");
  });

  it("falls back to 'keyword1' when matchedField is invalid", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "bogus" as never,
        matchedValue: "X",
        keywordGroup: "x",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    // For tx=1 only; need to provide matches for tx=2,3 too.
    raw.push(
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "Y",
        keywordGroup: "y",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: "Z",
        keywordGroup: "z",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    );
    const { cleaned } = validateMatches(raw, items);
    expect(cleaned[0].matchedField).toBe("keyword1");
  });

  // ---------------------------------------------------------------------
  // Regression: the LLM has been seen to emit the LITERAL STRING "null"
  // (4 characters, JSON-encoded as `"null"`) in place of the JSON null
  // for `suggestedAccountEuId`. The tool schema now permits `["string",
  // "null"]`, but a future schema change could regress — so we also
  // coerce here. The downstream extension's `buildKeywordRows` filters
  // via strict `=== null`, so coerced-as-null entries land in the Codec
  // fallback bucket rather than slipping through as a regular row with
  // accountEuId=`"null"`.
  // ---------------------------------------------------------------------

  it('coerces literal string "null" → null for suggestedAccountEuId', () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "IPTAL",
        keywordGroup: "iptal",
        suggestedAccountEuId: "null" as unknown as null,
        suggestedAccountName: "Firm A",
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "ODEME",
        keywordGroup: "odeme",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: ".",
        keywordGroup: "unknown",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const { cleaned } = validateMatches(raw, items);
    expect(cleaned[0].suggestedAccountEuId).toBeNull();
  });

  it("coerces empty-string + whitespace suggestedAccountEuId → null", () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "X",
        keywordGroup: "x",
        suggestedAccountEuId: "" as unknown as null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "Y",
        keywordGroup: "y",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: "Z",
        keywordGroup: "z",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const { cleaned } = validateMatches(raw, items);
    expect(cleaned[0].suggestedAccountEuId).toBeNull();
    expect(cleaned[1].suggestedAccountEuId).toBeNull();
  });

  it('coerces literal "null" string for suggestedAccountName → null', () => {
    const raw: ItemMatch[] = [
      {
        transactionId: 1,
        matchedField: "keyword1",
        matchedValue: "X",
        keywordGroup: "x",
        suggestedAccountEuId: "acc-1",
        suggestedAccountName: "null" as unknown as null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 2,
        matchedField: "keyword1",
        matchedValue: "Y",
        keywordGroup: "y",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
      {
        transactionId: 3,
        matchedField: "keyword1",
        matchedValue: "Z",
        keywordGroup: "z",
        suggestedAccountEuId: null,
        suggestedAccountName: null,
        confidence: "low",
        reasoning: "",
      },
    ];
    const { cleaned } = validateMatches(raw, items);
    expect(cleaned[0].suggestedAccountName).toBeNull();
  });
});
describe("catalog evidence and local routing", () => {
  const catalog = [
    { name: "Ada", acntEuId: "a" }, { name: "Bora", acntEuId: "b" },
  ];
  it("packs strong candidates into their own batches without adding requests", () => {
    const items = Array.from({ length: 100 }, (_, index) =>
      makeItem(index + 1, index % 2 === 0 ? "EVET" : "Bora"));
    const batches = planBatches(items, catalog, []);
    expect(batches.map(batch => batch.length)).toEqual([50, 50]);
    expect(batches[0].every(item => item.keyword1 === "Bora")).toBe(true);
    expect(new Set(batches.flat().map(item => item.transactionId)).size).toBe(items.length);
  });

  it("keeps catalog indices stable and falls back for evidence-poor records", () => {
    const known = makeItem(1, "", "Bora");
    const unknown = makeItem(2, "EVET");
    const narrow = scopeCandidates([known], catalog, []);
    expect(buildUserPrompt(catalog, [known], [], narrow)).toContain("2. name=Bora");
    expect(buildUserPrompt(catalog, [known], [], narrow)).not.toContain("1. name=Ada");
    const mixed = scopeCandidates([known, unknown], catalog, []);
    expect(buildUserPrompt(catalog, [known, unknown], [], mixed)).toContain("1. name=Ada");
    expect(lookupFirmEvidence({ transactionIds: [1] }, [known], catalog, [])).toMatchObject([
      { transactionId: 1, hits: [{ candidate: 2, field: "keyword2" }] },
    ]);
    expect(lookupFirmEvidence({ transactionIds: [2] }, [known], catalog, [])).toHaveProperty("error");
  });

  it("handles distinctive typos across firms and preserves ambiguous alternatives", () => {
    const firms = [
      { name: "AKSIGORTA ---- Insurance (AK%)", acntEuId: "a" },
      { name: "AKTIF ---- AKTIFBANK (AKTIF%)", acntEuId: "b" },
      { name: "YURTICIKARGO ---- Carrier", acntEuId: "c" },
    ];
    const items = ["AKSISIGORTA", "AKSIGOTA", "AKSIKORTA", "AKSIGPRTA", "AKIFBANK", "YURTICIKAGRO", "1234567890"]
      .map((keyword, index) => makeItem(index + 1, keyword));
    expect(classifyLocally(items, firms, []).map(result => result.suggestedAccountEuId))
      .toEqual(["a", "a", "a", "a", "b", "c", null]);
    const uncertain = validateMatches([{ transactionId: 7, matchedField: "keyword1", matchedValue: "1234567890",
      keywordGroup: "unknown", confidence: "medium", suggestedAccountEuId: 3 }], items, firms).cleaned[0];
    expect(uncertain).toMatchObject({ reviewStatus: "suggested", suggestionSource: "model", confidence: "low", suggestedAccountEuId: "c" });
    const ambiguous = [...firms, { name: "AKSIGOTO", acntEuId: "d" }];
    expect(classifyLocally([items[1]], ambiguous, [])[0].reviewStatus).toBe("conflict");
    const recovered = validateMatches([{ transactionId: 2, matchedField: "keyword2", matchedValue: "",
      keywordGroup: "unknown", confidence: "low", suggestedAccountEuId: null }], items, firms).cleaned[0];
    expect(recovered).toMatchObject({ reviewStatus: "suggested", suggestedAccountEuId: "a", matchedValue: "AKSIGOTA" });
  });

  it("assigns only an explicit detailed model fallback to Codec", () => {
    const catalog = [{ name: "Ada", acntEuId: "a" }];
    const items = [makeItem(1, "Bir firma bulunamadı"), makeItem(2, "Model sonucu bozuk"), makeItem(3, "Model sonucu yok")];
    const result = validateMatches([
      { transactionId: 1, matchedField: "keyword1", matchedValue: "Bir firma bulunamadı", suggestedAccountEuId: null },
      { transactionId: 2, matchedField: "keyword1", matchedValue: "Model sonucu bozuk" },
    ], items, catalog, [], undefined, true);
    expect(result.cleaned[0]).toMatchObject({
      reviewStatus: "unmatched", suggestionSource: "model", suggestedAccountEuId: null,
    });
    expect(result.cleaned[1]).toMatchObject({ reviewStatus: "incomplete" });
    expect(result.missing).toEqual([3]);
  });

  it("formats each catalog entry on a separate line and attaches nonbinding evidence", () => {
    const catalog = [
      { name: "MOBILET ---- Account A", acntEuId: "a" },
      { name: "MOBILET ---- Account B", acntEuId: "b" },
      { name: "LCW ---- Retail (LC[WV]%)", acntEuId: "lcw" },
    ];
    const prompt = buildUserPrompt(catalog, [makeItem(1, "MOBILEY"), makeItem(2, "LVC")], [], undefined, true);
    expect(prompt).toContain("1. name=MOBILET ---- Account A\n2. name=MOBILET ---- Account B\n3. name=LCW ---- Retail (LC[WV]%)");
    expect(prompt).not.toContain(" | candidates=");
    expect(prompt).toContain('"candidate":1,"field":"keyword1","clue":"mobiley"');
    expect(prompt).toContain('"candidate":2,"field":"keyword1","clue":"mobiley"');
    expect(prompt).toContain('"candidate":3,"field":"keyword1","clue":"lvc"');
  });

  it("recovers confirmed variants and unique spelling against unrelated model guesses or fallback", () => {
    const catalog = [
      { name: "LCW ---- Retail (LC[WV]%)", acntEuId: "lcw" }, { name: "IYZICO", acntEuId: "iyz" },
      { name: "AKSIGORTA", acntEuId: "aks" }, { name: "DEFACTO", acntEuId: "unrelated" },
    ];
    const items = [makeItem(1, "LVC", "IPTAL"), makeItem(2, "IYZ", "7CO"),
      makeItem(3, "AKSIGPRTA"), makeItem(4, "EVET", "İPTAL", "3525")];
    const result = validateMatches(items.map(item => ({
      transactionId: item.transactionId, matchedField: "keyword1", matchedValue: item.keyword1,
      suggestedAccountEuId: item.transactionId === 1 ? null : 4,
    })), items, catalog, [], undefined, true);
    expect(result.cleaned.map(match => [match.reviewStatus, match.suggestedAccountEuId])).toEqual([
      ["suggested", "lcw"], ["suggested", "iyz"], ["suggested", "aks"], ["unmatched", null],
    ]);
    expect(result.cleaned[0]).toMatchObject({ matchedField: "keyword1", matchedValue: "LVC" });
  });

  it("keeps model choices among real alternatives and requires evidence for other choices", () => {
    const catalog = [
      { name: "MOBILET ---- Account A", acntEuId: "a" },
      { name: "MOBILET ---- Account B", acntEuId: "b" },
      { name: "DEFACTO", acntEuId: "d" },
    ];
    const items = [makeItem(1, "MOBILEY"), makeItem(2, "MOBILEY"), makeItem(3, "MT Cüzdan"),
      makeItem(4, "MOBILEY")];
    const result = validateMatches([
      { transactionId: 1, matchedField: "keyword1", matchedValue: "MOBILEY", suggestedAccountEuId: 2 },
      { transactionId: 2, matchedField: "keyword1", matchedValue: "MOBILEY", suggestedAccountEuId: 3 },
      { transactionId: 3, matchedField: "keyword1", matchedValue: "MT Cüzdan", suggestedAccountEuId: 1,
        reasoning: "MT, Mobilet cüzdanının kısaltması olabilir." },
      { transactionId: 4, matchedField: "keyword1", matchedValue: "Account A", suggestedAccountEuId: 1 },
    ], items, catalog, [], undefined, true);
    expect(result.cleaned.map(match => [match.reviewStatus, match.suggestedAccountEuId])).toEqual([
      ["suggested", "b"], ["incomplete", null], ["suggested", "a"], ["incomplete", null],
    ]);
  });

  it("preserves a detailed model verdict and explanation when the local heuristic disagrees", () => {
    const catalog = [{ name: "Ada", acntEuId: "a" }, { name: "Bora", acntEuId: "b" }];
    const items = [makeItem(1, "Ada", "EVET", "Bora için bildirim")];
    const model = { transactionId: 1, matchedField: "msgContent", matchedValue: "Bora",
      suggestedAccountEuId: 2, reasoning: "İkinci alan genel. Mesajda Bora geçiyor." };
    expect(validateMatches([model], items, catalog, [], undefined, true).cleaned[0]).toMatchObject({
      reviewStatus: "suggested", suggestionSource: "model", suggestedAccountEuId: "b",
      reasoning: expect.stringContaining(model.reasoning),
    });
    expect(validateMatches([{ ...model, suggestedAccountEuId: 99 }], items, catalog, [], undefined, true).cleaned[0])
      .toMatchObject({ reviewStatus: "incomplete", suggestedAccountEuId: null });
  });

  it("uses catalog code transpositions and keeps valid model choices among duplicate accounts", () => {
    const catalog = [
      { name: "LCW ---- Retail (LC[WV]%)", acntEuId: "lcw" },
      { name: "MOBILET ---- Account A", acntEuId: "a" },
      { name: "MOBILET ---- Account B", acntEuId: "b" },
    ];
    const items = [makeItem(1, "LVC"), makeItem(2, "MOBILEY"), makeItem(3, "L")];
    const replies = [
      { transactionId: 1, matchedField: "keyword1", matchedValue: "LVC", suggestedAccountEuId: null },
      { transactionId: 2, matchedField: "keyword1", matchedValue: "MOBILEY", suggestedAccountEuId: 3 },
      { transactionId: 3, matchedField: "keyword1", matchedValue: "L", suggestedAccountEuId: null },
    ];
    const local = classifyLocally(items, catalog, []);
    expect(local[0].suggestedAccountEuId).toBe("lcw");
    expect(local[1]).toMatchObject({ reviewStatus: "conflict", candidateAccountIds: ["a", "b"] });
    const result = validateMatches(replies, items, catalog).cleaned;
    expect(result[0]).toMatchObject({ reviewStatus: "suggested", suggestedAccountEuId: "lcw" });
    expect(result[1]).toMatchObject({ reviewStatus: "suggested", suggestionSource: "model", suggestedAccountEuId: "b" });
    expect(result[2].reviewStatus).toBe("incomplete");
    expect(validateMatches([{ ...replies[1], suggestedAccountEuId: 1 }], items, catalog).cleaned[0].reviewStatus)
      .toBe("conflict");
  });

  it("uses confirmed spelling aliases only for catalog accounts and whole keywords", () => {
    const catalog = ["IDO", "KLIQ", "LCW", "IYZICO"].map(name => ({ name, acntEuId: name }));
    const keywords = ["ISO", "İDİ", "KLQ", "LCM", "lcv", "L C M", "LC", "LSV", "IYIZOCE", "IYZ 7CO", "IZIYCO"];
    const items = keywords.map((keyword, index) => makeItem(index + 1, keyword));
    expect(classifyLocally(items, catalog, []).map(match => match.suggestedAccountEuId)).toEqual(
      ["IDO", "IDO", "KLIQ", "LCW", "LCW", "LCW", "LCW", "LCW", "IYZICO", "IYZICO", "IYZICO"],
    );
    expect(classifyLocally([makeItem(1, "IYZ", "7CO")], catalog, [])[0].suggestedAccountEuId).toBe("IYZICO");
    expect(classifyLocally([makeItem(1, "", "", "ISO")], catalog, [])[0].reviewStatus).toBe("incomplete");
    expect(classifyLocally([items[0]], catalog.slice(1), [])[0].reviewStatus).toBe("incomplete");
  });

  it("uses a split cancellation code only when both keywords identify a catalog account", () => {
    const bank = { name: "ONIPTAL ---- Opt-out account", acntEuId: "bank" };
    const duplicate = { name: "ONIPTAL ---- Alternate format", acntEuId: "bank" };
    const items = [makeItem(1, "0N", "iptal"), makeItem(2, "0N", "İPTAL"), makeItem(3, "0N", "İPTA"),
      makeItem(4, "0N"), makeItem(5, "XX", "İPTA"), makeItem(6, "0N", "EVET")];
    const results = classifyLocally(items, [bank, duplicate], []);
    expect(results.map(m => m.reviewStatus)).toEqual([
      "suggested", "suggested", "suggested", "incomplete", "incomplete", "incomplete",
    ]);
    expect(results.slice(0, 3).every(m => m.suggestedAccountEuId === "bank")).toBe(true);
    expect(classifyLocally([items[0]], [bank, { ...duplicate, acntEuId: "other" }], [])[0].reviewStatus).toBe("conflict");
  });

  it("allows model confirmation of uniquely joined words while local remains pending", () => {
    const catalog = [{ name: "Bora Kargo", acntEuId: "b" }];
    const items = [makeItem(1, "EVET", "BORAKARGO")];
    expect(classifyLocally(items, catalog, [])[0].reviewStatus).toBe("incomplete");
    const answer = { transactionId: 1, matchedField: "keyword2", matchedValue: "BORAKARGO",
      suggestedAccountEuId: 1, keywordGroup: "bora", confidence: "medium" };
    expect(validateMatches([answer], items, catalog).cleaned[0]).toMatchObject({
      reviewStatus: "suggested", suggestedAccountEuId: "b",
    });
  });

  it("matches an unambiguous folded alias without overriding a Turkish spelling collision", () => {
    const accented = [{ name: "Işık Kargo", acntEuId: "a" }];
    expect(classifyLocally([makeItem(1, "ISIK KARGO")], accented, [])[0]).toMatchObject({
      reviewStatus: "suggested", suggestedAccountEuId: "a",
    });
    const catalog = [...accented, { name: "İsik Kargo", acntEuId: "b" }];
    expect(classifyLocally([makeItem(2, "Işık Kargo")], catalog, [])[0].suggestedAccountEuId).toBe("a");
    expect(classifyLocally([makeItem(3, "ISIK KARGO")], catalog, [])[0].reviewStatus).toBe("conflict");
  });

  it("isolates conflicts, generic-only inputs and stale rules", () => {
    const result = classifyLocally([
      makeItem(1, "EVET", "Ada"), makeItem(2, "Ada", "", "Bora"), makeItem(3, "EVET"),
    ], catalog, []);
    expect(result.map(m => m.reviewStatus)).toEqual(["suggested", "conflict", "incomplete"]);
    const stale = { id: "r", accountName: "Ada", acntEuId: "old", keywords: ["Bora"] };
    expect(classifyLocally([makeItem(4, "Bora")], catalog, [stale])[0].reviewStatus).toBe("incomplete");
  });
  it("rejects valid but unsupported firm IDs, invented quotes and malformed indices", () => {
    const items = [makeItem(1, "EVET", "Bora")];
    const raw = { transactionId: 1, matchedField: "keyword2", matchedValue: "Bora", confidence: "high",
      suggestedAccountEuId: 2, suggestedAccountName: "wrong", keywordGroup: "generic" };
    const validate = (change: object) => validateMatches([{ ...raw, ...change }], items, catalog).cleaned[0];
    expect(validate({})).toMatchObject({ reviewStatus: "suggested", suggestedAccountName: "Bora" });
    expect(validate({ suggestedAccountEuId: 1 }).reviewStatus).toBe("conflict");
    expect(validate({ matchedValue: "absent" })).toMatchObject({
      reviewStatus: "suggested", matchedValue: "Bora", matchedField: "keyword2",
    });
    expect(validate({ suggestedAccountEuId: 7 }).reviewStatus).toBe("incomplete");
  });
});
