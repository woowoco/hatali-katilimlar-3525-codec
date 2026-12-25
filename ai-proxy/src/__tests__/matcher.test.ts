import { describe, expect, it } from "vitest";
import { catalogAccounts, buildKeywordMatcher } from "../matcher.js";
import { classifyLocally, maskNumbers } from "../prompts.js";
import type { Customer, UnmatchedItem } from "../types.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const firm = (n: number, name: string): Customer => ({ acntEuId: id(n), name } as Customer);
const catalog = [
  firm(1, "IYZICO ---- IYZI ODEME A.S. (IYZICO%)"),
  firm(2, "EDENRED ---- EDENRED KURUMSAL COZUMLER"),
  firm(2, "ERD ---- EDENRED KURUMSAL COZUMLER"),
  firm(3, "DEMIRDOKUM ---- VAILLANT ISI SAN. (DMRDKM%)"),
  firm(4, "FLO ---- FLO MAGAZACILIK (FLO%)"),
  firm(4, "INSTREET ---- FLO MAGAZACILIK (INSTREET%)"),
  firm(5, "LCW ---- LC WAIKIKI (LC[WV]%)"),
  firm(6, "QNBSGR ---- QNB SAGLIK ([QOo][NnMm]B[SsŞş$][GgĞğ]R%)"),
  firm(7, "ONIPTAL ---- BURGAN BANK A.S."),
  firm(8, "MAVI ---- MAVI GIYIM"),
  firm(9, "BILGI ---- BILGI UNIVERSITESI"),
  firm(10, "PENTI ---- PENTI CORAP"),
];
const item = (keyword1: string, keyword2 = "", msgContent = ""): UnmatchedItem =>
  ({ transactionId: 1, keyword1, keyword2, msgContent } as UnmatchedItem);
const local = (...texts: [string, string?, string?]) => classifyLocally([item(...texts)], catalog, [])[0];

describe("typo-tolerant keyword matching", () => {
  it.each([
    ["ycizo", 1], ["IYCIZO", 1], ["iyizco", 1], ["İYZİCO", 1], ["RET:IYZKO", 1],
    ["DMRDMK", 3], ["RED:DMRDKM", 3], ["LWC", 5], ["LSW", 5], ["QNBSRG", 6], ["GNBSGR", 6],
    ["RETGFLO", 4], ["FİLO", 4], ["ÇIKIŞMAVİ", 8], ["PENT", 10],
  ])("reads %s as the intended firm", (text, expected) => {
    expect(local(text)).toMatchObject({ reviewStatus: "suggested", suggestedAccountEuId: id(expected) });
  });

  it("joins keywords that were split into two fields", () => {
    expect(local("IN", "STREET").suggestedAccountEuId).toBe(id(4));
    expect(local("İPTAL", "ON").suggestedAccountEuId).toBe(id(7));
    expect(local("EDEN", "RED").suggestedAccountEuId).toBe(id(2));
  });

  it("never reads the reject command RED as a firm", () => {
    for (const text of ["RED", "RET", "red", "SMS RED"]) expect(local(text).suggestedAccountEuId).toBeNull();
    expect(local("RED", "RED", "RED").suggestedAccountEuId).toBeNull();
    expect(local("RED", "DMRDKM").suggestedAccountEuId).toBe(id(3));
  });

  it("does not take everyday words in a sentence for a firm", () => {
    expect(local("BEN", "BİLGİ", "ALMAK ISTIYORUM NASIL OLACAK").suggestedAccountEuId).toBeNull();
    expect(local("BILGI").suggestedAccountEuId).toBe(id(9));
  });

  it("marks corrected spellings as medium and explains them", () => {
    expect(local("IYCIZO")).toMatchObject({ confidence: "medium", reasoning: expect.stringContaining("IYZICO") });
    expect(local("IYZICO").confidence).toBe("high");
  });

  it("keeps two equally close firms apart instead of guessing", () => {
    const twins = [firm(1, "ABCDEX ---- BIR"), firm(2, "ABCDEY ---- IKI")];
    expect(classifyLocally([item("ABCDEM")], twins, [])[0].reviewStatus).not.toBe("suggested");
  });

  it("offers uncertain look-alikes as hints only", () => {
    const { best } = buildKeywordMatcher(catalog)(item("XQWZKT"));
    expect(best).toEqual([]);
  });

  it("lists every account once with the code people really text", () => {
    const accounts = catalogAccounts(catalog);
    expect(accounts).toHaveLength(10);
    expect(accounts.find(account => account.id === id(3))?.keywords).toEqual(["DEMIRDOKUM", "DMRDKM"]);
    expect(accounts.find(account => account.id === id(4))).toMatchObject({ index: 5, keywords: ["FLO", "INSTREET"] });
  });
});

describe("maskNumbers", () => {
  it("hides ID, phone and card numbers but keeps short codes", () => {
    expect(maskNumbers("RET 3525")).toBe("RET 3525");
    expect(maskNumbers("tc 12345678901 tel 0532 111 22 33")).toBe("tc ####### tel #######");
    expect(maskNumbers(undefined)).toBe("");
  });
});

describe("single-letter keywords", () => {
  const brand = [firm(1, "M&S ---- MARKA MAGAZACILIK (M[SsŞş]%)")];
  const decide = (keyword1: string, msgContent: string) =>
    classifyLocally([{ transactionId: 1, keyword1, keyword2: "", msgContent } as UnmatchedItem], brand, [])[0].suggestedAccountEuId;
  it("reads M&S but not a word that lost its letters", () => {
    expect(decide("M&S", "")).toBe(id(1));
    expect(decide("0536", "beni arar m s n z yoksa")).toBeNull();
  });
});
