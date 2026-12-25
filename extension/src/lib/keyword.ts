import type { Customer } from "../types.js";
import { firmParts, normalizeSearch } from "./firms.js";

type Texts = { keyword1?: string | null; keyword2?: string | null; msgContent?: string | null };

export interface FoundKeyword {
  /** Catalog keyword of the account, e.g. INSTREET under FLO. */
  keyword: string;
  /** What the message really says, when it is spelled differently. */
  typed?: string;
}

const compact = (text: string) => normalizeSearch(text).replace(/[^\p{L}\p{N}]/gu, "");
/** Opt-out words: they never name a keyword by themselves. */
const COMMAND = /^(sms)?(ret|red|iptal|cikis|stop|sms)$/;

/** Typing mistakes between two words: wrong, missing, extra or swapped letters. */
function mistakes(a: string, b: string): number {
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = last;
    last = row;
  }
  return last[b.length];
}

/**
 * Names the keyword behind an assignment. One account collects many of them:
 * FLO, INS, INSTREET and LJK are all charged to FLO. The firm is already
 * decided here, so this only explains it and never changes it.
 *
 * `term` is the text the matcher decided on. It is trusted before other words.
 * How the firm was chosen limits what may be claimed: a catalog match allows
 * misspellings and an account's only keyword, a model's suggestion only
 * misspellings, and the operator's own choice only a keyword that is written out.
 */
export type ChosenBy = "catalog" | "model" | "operator";

export function keywordFinder(customers: readonly Customer[]) {
  const accounts = new Map<string, Map<string, string>>();
  for (const { acntEuId, name } of customers) {
    const { head } = firmParts(name);
    const label = head.replace(/\s+\([^()]*\)\s*$/, "");
    const heads = accounts.get(acntEuId) ?? new Map<string, string>();
    accounts.set(acntEuId, heads);
    const key = compact(label);
    if (key.length > 1 && !heads.has(key)) heads.set(key, label);
  }

  return (item: Texts, accountEuId: string, term = "", chosenBy: ChosenBy = "catalog"): FoundKeyword | null => {
    const heads = [...accounts.get(accountEuId) ?? []];
    const words = [item.keyword1, item.keyword2, item.msgContent].flatMap(field => (field ?? "").split(/[^\p{L}\p{N}&\u0307]+/u))
      .map(raw => ({ raw, key: compact(raw) })).filter(word => word.key);
    const joined = words.flatMap((_, i) => [2, 3].map(size => words.slice(i, i + size))
      .filter(part => part.length > 1).map(part => ({ raw: part.map(w => w.raw).join(" "), key: part.map(w => w.key).join("") })));
    const texts = [...words, ...joined];
    // "RETGINS": the matcher split the command off, so the term is no whole word.
    const wanted = compact(term);
    if (wanted.length > 1 && !texts.some(text => text.key === wanted) && texts.some(text => text.key.includes(wanted))) {
      const glued = { raw: wanted.toUpperCase(), key: wanted };
      words.push(glued);
      texts.push(glued);
    }

    // Written out: the longest keyword wins, so INSTREET is not read as INS.
    const exact = heads.filter(([key]) => texts.some(text => text.key === key)).sort((a, b) => b[0].length - a[0].length)[0];
    if (exact) return { keyword: exact[1] };
    const starts = heads.flatMap(([key, label]) => key.length < 3 ? [] : words.filter(word => word.key.startsWith(key))
      .map(word => ({ key, label, word }))).sort((a, b) => b.key.length - a.key.length)[0];
    if (chosenBy === "operator") return starts ? { keyword: starts.label, typed: starts.word.raw } : null;

    const decided = texts.filter(text => text.key === wanted);
    let best: { cost: number; label: string; raw: string } | undefined;
    for (const { raw, key: text } of decided.length ? decided : words) {
      if (text.length < 2 || COMMAND.test(text)) continue;
      for (const [key, label] of heads) {
        // Catalog codes such as IPTALSINOZ hold the command, the text may not.
        for (const form of new Set([key, key.replace(/^(red|ret|iptal)(?=.{2})|(?<=.{2})iptal$/, "")])) {
          const cost = mistakes(text, form);
          const limit = form.length <= 3 ? 1 : form.length <= 5 ? 2 : 3;
          if (cost <= limit && cost < Math.max(form.length, text.length) / 2 && (!best || cost < best.cost)) best = { cost, label, raw };
        }
      }
    }
    if (best && (!starts || best.cost < starts.word.key.length - starts.key.length)) return { keyword: best.label, typed: best.raw };
    if (starts) return { keyword: starts.label, typed: starts.word.raw };
    return chosenBy === "catalog" && heads.length === 1 && decided.length ? { keyword: heads[0][1], typed: decided[0].raw } : null;
  };
}
