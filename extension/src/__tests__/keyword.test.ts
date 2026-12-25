import { describe, expect, it } from "vitest";
import { keywordFinder } from "../lib/keyword.js";

const find = keywordFinder([
  ...["FLO", "INS", "INSTREET", "LJK"].map(head => ({ name: `${head} ---- FLO MAĞAZACILIK (${head}%)`, acntEuId: "f" })),
  { name: "DEMIRDOKUM ---- VAILLANT (DMRDKM%)", acntEuId: "d" },
]);
const text = (keyword1: string, keyword2 = "", msgContent = "") => ({ keyword1, keyword2, msgContent });

describe("matched keyword", () => {
  it("names the keyword, not the account's first name", () => {
    expect(find(text("RET", "INSTREET"), "f", "instreet")).toEqual({ keyword: "INSTREET" });
    expect(find(text("RET", "İNS"), "f", "ins")).toEqual({ keyword: "INS" });
    expect(find(text("x", "", "IN Street indirim"), "f")).toEqual({ keyword: "INSTREET" });
  });
  it("shows a misspelling next to the keyword it was read as", () => {
    expect(find(text("RET", "İnstreed"), "f", "instreed")).toEqual({ keyword: "INSTREET", typed: "İnstreed" });
    expect(find(text("RETJLK"), "f", "jlk")).toEqual({ keyword: "LJK", typed: "JLK" });
    expect(find(text("DMR", "DKM"), "d", "dmrdkm")).toEqual({ keyword: "DEMIRDOKUM", typed: "DMR DKM" });
  });
  it("claims no keyword for guesses that have none", () => {
    expect(find(text("BİZ"), "f", "biz", "model")).toBeNull();
    expect(find(text("DMRDKM"), "d", "dmrdkm", "model")).toBeNull();
    expect(find(text("JLK"), "f", "", "operator")).toBeNull();
    expect(find(text("LJK"), "f", "", "operator")).toEqual({ keyword: "LJK" });
    expect(find(text("FLO"), "gone", "flo")).toBeNull();
  });
});
