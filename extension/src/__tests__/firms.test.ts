import { describe, expect, it } from "vitest";
import { firmDirectory, firmParts, searchDoc, searchFirms, searchMatcher } from "../lib/firms.js";
import { CODEC_ACCOUNT_EU_ID } from "../types.js";

const customers = [
  { name: "IYZICO ---- IYZI ÖDEME A.Ş. (IYZ%)", acntEuId: "i" },
  { name: "FLO ---- FLO MAĞAZACILIK (FLO%)", acntEuId: "f" },
  { name: "POLARIS ---- FLO MAĞAZACILIK (POLA%)", acntEuId: "f" },
  { name: "Codec", acntEuId: CODEC_ACCOUNT_EU_ID },
];

describe("record search", () => {
  const hit = (query: string, ...texts: string[]) => searchMatcher(query)!(...texts.map(searchDoc));
  it("needs every word, in any order and in any field", () => {
    expect(hit("mavi ÇIKIŞ", "#12", "Çıkış MAVİ")).toBe(true);
    expect(hit("magazacilik ins", "RET INS", "FLO MAĞAZACILIK")).toBe(true);
    expect(hit("mavi iptal", "Çıkış MAVİ")).toBe(false);
  });
  it("finds split words, numbers in the text and transaction numbers", () => {
    expect(hit("instreet", "ndirim IN Street mağaza")).toBe(true);
    expect(hit("in street", "INSTREET")).toBe(true);
    expect(hit("ins", "main store")).toBe(false);
    expect(hit("0388", "M 0388023942")).toBe(true);
    expect(hit("#12", "#1234", "x")).toBe(true);
    expect(hit("#3525", "#99", "SMS 3525")).toBe(false);
  });
  it("treats an empty query as no search", () => {
    expect([searchMatcher("  "), searchMatcher("#")]).toEqual([null, null]);
  });
});

describe("firm directory", () => {
  it("shows an account once with all its keywords, without Codec", () => {
    expect(firmDirectory(customers).map(firm => [firm.id, firm.heads])).toEqual([["f", ["FLO", "POLARIS"]], ["i", ["IYZICO"]]]);
  });
  it("splits a catalog name", () => {
    expect(firmParts(customers[0].name)).toEqual({ head: "IYZICO", company: "IYZI ÖDEME A.Ş." });
    expect(firmParts(null).head).toBe("Bilinmeyen firma");
  });
  it("finds firms without accents and puts keyword hits first", () => {
    const firms = firmDirectory(customers);
    expect(searchFirms(firms, "ıyzi")[0].id).toBe("i");
    expect(searchFirms(firms, "magazacilik").map(firm => firm.id)).toEqual(["f"]);
    expect(searchFirms(firms, "yok")).toEqual([]);
  });
});
