import { CODEC_ACCOUNT_EU_ID, CODEC_ACCOUNT_NAME, type Customer } from "../types.js";

/** One selectable firm. The catalog repeats an account once per keyword. */
export interface FirmEntry {
  id: string;
  /** Catalog name of the first row, stored with a decision. */
  name: string;
  heads: string[];
  company: string;
}

/** Case, accent and dotless-i independent form for searching. */
export function normalizeSearch(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
}

export interface SearchDoc {
  text: string;
  /** Letters and digits only, so "IN Street" is found as "instreet". */
  compact: string;
}

export function searchDoc(text: string): SearchDoc {
  const normal = normalizeSearch(text);
  return { text: normal, compact: normal.replace(/[^\p{L}\p{N}]/gu, "") };
}

/**
 * Record search: every word has to occur somewhere, in any order. A query of
 * four or more characters also matches text that is split differently.
 * Returns null for an empty query.
 */
export function searchMatcher(query: string): ((...docs: (SearchDoc | undefined)[]) => boolean) | null {
  const { text, compact } = searchDoc(query);
  const words = text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word));
  if (words.length === 0) return null;
  return (...docs) => words.every(word => docs.some(doc => doc?.text.includes(word))) ||
    (compact.length >= 4 && !text.includes("#") && docs.some(doc => doc?.compact.includes(compact)));
}

/** "FLO ---- FLO MAĞAZACILIK (FLO%)" → head "FLO", company "FLO MAĞAZACILIK". */
export function firmParts(name: string | null | undefined): { head: string; company: string } {
  const [head, ...rest] = (name ?? "").split(/\s+-{4}\s+/);
  return { head: head.trim() || "Bilinmeyen firma", company: rest.join(" ").replace(/\s*\([^()]*\)\s*$/, "").trim() };
}

export function firmDirectory(customers: readonly Customer[]): FirmEntry[] {
  const firms = new Map<string, FirmEntry>();
  for (const { acntEuId, name } of customers) {
    if (!acntEuId || acntEuId === CODEC_ACCOUNT_EU_ID) continue;
    const { head, company } = firmParts(name);
    const firm = firms.get(acntEuId);
    if (!firm) firms.set(acntEuId, { id: acntEuId, name, heads: [head], company });
    else if (!firm.heads.includes(head)) firm.heads.push(head);
  }
  return [...firms.values()].sort((a, b) => a.heads[0].localeCompare(b.heads[0], "tr"));
}

export const CODEC_FIRM: FirmEntry = {
  id: CODEC_ACCOUNT_EU_ID, name: CODEC_ACCOUNT_NAME, heads: [CODEC_ACCOUNT_NAME], company: "Firması bulunamayan kayıtlar",
};

/** Keywords that start with the query come first, then any other hit. */
export function searchFirms(firms: readonly FirmEntry[], query: string): FirmEntry[] {
  const q = normalizeSearch(query.trim());
  if (!q) return [...firms];
  const rank = (firm: FirmEntry) => {
    const heads = firm.heads.map(normalizeSearch);
    if (heads.includes(q)) return 0;
    if (heads.some(head => head.startsWith(q))) return 1;
    return heads.some(head => head.includes(q)) || normalizeSearch(firm.company).includes(q) ? 2 : 3;
  };
  return firms.map(firm => ({ firm, rank: rank(firm) })).filter(hit => hit.rank < 3)
    .sort((a, b) => a.rank - b.rank).map(hit => hit.firm);
}
