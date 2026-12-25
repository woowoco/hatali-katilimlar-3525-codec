/**
 * Offline typo benchmark. Run with:
 * node --import tsx tests/measure-typos.ts <capture.har> [typos-per-keyword]
 *
 * The HAR has no "true firm" labels, so this builds a labelled set instead:
 * it takes every keyword of the captured catalog, damages it the way phone
 * users do (neighbour key, swapped, dropped, doubled or cut-off letters) and
 * checks which firm the local engine suggests. The damage is random but seeded,
 * so runs are comparable. It measures spelling tolerance only, not real traffic.
 */
import { readFileSync } from "node:fs";
import { classifyLocally } from "../ai-proxy/src/prompts.js";
import { foldText } from "../ai-proxy/src/matcher.js";
import type { Customer, UnmatchedItem } from "../ai-proxy/src/types.js";

const [capturePath, perKeyword = "6"] = process.argv.slice(2);
if (!capturePath) throw new Error("Provide the path to a local HAR capture.");
const entries = JSON.parse(readFileSync(capturePath, "utf8").replace(/^\uFEFF/, "")).log.entries as Array<{
  request: { url: string }; response: { status: number; content: { text?: string; encoding?: string } };
}>;
const capture = entries.filter(e => e.request.url.endsWith("/GetCustomersToBeCharged") && e.response.status === 200).at(-1);
if (!capture?.response.content.text) throw new Error("No captured customer list.");
const { text, encoding } = capture.response.content;
const customers = JSON.parse(encoding === "base64" ? Buffer.from(text, "base64").toString("utf8") : text).resultObject as Customer[];

let seed = 3525;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = <T>(list: ArrayLike<T>) => list[Math.floor(random() * list.length)];
const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const neighbour = (letter: string) => {
  const r = rows.findIndex(row => row.includes(letter));
  if (r < 0) return letter;
  const c = rows[r].indexOf(letter);
  return pick([rows[r][c - 1], rows[r][c + 1], rows[r + 1]?.[c], rows[r - 1]?.[c]].filter(Boolean) as string[]);
};
function damage(word: string): string {
  const i = Math.floor(random() * word.length);
  switch (Math.floor(random() * 5)) {
    case 0: return word.slice(0, i) + neighbour(word[i]) + word.slice(i + 1);
    case 1: return i + 1 < word.length ? word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2) : word.slice(0, -1);
    case 2: return word.slice(0, i) + word.slice(i + 1);
    case 3: return word.slice(0, i) + word[i] + word.slice(i);
    default: return word.slice(0, -1);
  }
}

const accounts = new Map<string, Set<string>>();
for (const customer of customers) {
  const keyword = foldText(customer.name.split(/\s+----\s+/)[0]).replaceAll(" ", "");
  if (/^[a-z]{4,}$/.test(keyword) && !/^(cod|test|xyz|zzz)/.test(keyword)) {
    accounts.set(keyword, (accounts.get(keyword) ?? new Set()).add(customer.acntEuId));
  }
}
const cases: { item: UnmatchedItem; accounts: Set<string>; keyword: string }[] = [];
for (const [keyword, ids] of accounts) {
  for (let n = 0; n < Number(perKeyword); n++) {
    let typo = damage(keyword);
    if (keyword.length >= 7 && random() < 0.4) typo = damage(typo);
    if (typo === keyword) continue;
    cases.push({ keyword, accounts: ids, item: { transactionId: cases.length + 1, phone: "", keyword1: (n % 2 ? "RET:" : "") + typo.toUpperCase(),
      keyword2: "", msgContent: "", shortCode: "3525", msgDate: "", id: "" } });
  }
}
const started = performance.now();
const results = classifyLocally(cases.map(c => c.item), customers, []);
const report = (group: typeof cases) => {
  const matches = group.map(c => ({ c, m: results[c.item.transactionId - 1] }));
  const suggested = matches.filter(({ m }) => m.reviewStatus === "suggested");
  const right = suggested.filter(({ c, m }) => c.accounts.has(m.suggestedAccountEuId!)).length;
  const percent = (part: number, all: number) => all ? Math.round(part / all * 1000) / 10 : null;
  return { cases: group.length, suggested: suggested.length, right, wrong: suggested.length - right,
    precisionPercent: percent(right, suggested.length), correctPercent: percent(right, group.length),
    leftForModel: group.length - suggested.length };
};
console.log(JSON.stringify({
  milliseconds: Math.round(performance.now() - started), all: report(cases),
  bare: report(cases.filter(c => !c.item.keyword1.startsWith("RET:"))), afterCommand: report(cases.filter(c => c.item.keyword1.startsWith("RET:"))),
  length4to5: report(cases.filter(c => c.keyword.length <= 5)), length6plus: report(cases.filter(c => c.keyword.length >= 6)),
}, null, 1));
if (process.env.SHOW_WRONG) {
  for (const c of cases) {
    const m = results[c.item.transactionId - 1];
    if (m.reviewStatus === "suggested" && !c.accounts.has(m.suggestedAccountEuId!)) {
      console.log(c.keyword, c.item.keyword1, "->", m.suggestedAccountName?.split(" ----")[0]);
    }
  }
}
