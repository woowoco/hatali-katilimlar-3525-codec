import type { Customer, MatchField, UnmatchedItem } from "./types.js";

/**
 * Typo-tolerant catalog matcher. READ-ONLY: it only proposes candidates.
 *
 * Every catalog row looks like `HEAD ---- Company (SQL LIKE pattern)`. The
 * pattern is the keyword subscribers are really told to text: DEMIRDOKUM is
 * reached with `DMRDKM%`, VAILLANT with `VLLNT%`. Earlier versions ignored it,
 * and treated the opt-out command itself ("RED") as a misspelled firm code
 * ("ERD"). This module therefore works in three steps:
 *   1. parse each pattern into a sequence of accepted letters,
 *   2. peel opt-out commands and fillers off the message,
 *   3. compare what is left using costs that reflect real typing mistakes.
 */

/** Lowercase, drop diacritics, keep letters and digits separated by a space. */
export function foldText(value: string): string {
  return value.toLocaleLowerCase("tr-TR").normalize("NFD").replace(/\p{M}/gu, "")
    .replaceAll("ı", "i").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

type OptOut = "red" | "iptal" | "cikis" | "stop";

const OPT_OUT_WORDS = new Map<string, OptOut>([
  ...["ret", "red", "rett", "redd", "retg", "redg", "tet", "eet", "rer", "rwt", "rey", "reet", "reed", "ren", "rret", "rred"]
    .map(word => [word, "red"] as const),
  ...["iptal", "ipta", "iptall", "iiptal", "ptal", "iptl", "iptak", "iptsl", "optal", "irtal", "ipatl", "itpal",
    "iptali", "iptalini", "ipt", "intisit"].map(word => [word, "iptal"] as const),
  ...["cikis", "cekis", "ckis", "cik", "cks", "ck", "cikmak"].map(word => [word, "cikis"] as const),
  ["stop", "stop"],
]);

/** Words of the instruction text itself. They never identify a firm. */
const FILLERS = new Set(["sms", "smsret", "smsred", "3525", "yaz", "yazip", "yazin", "gonder", "gonderin", "icin", "e", "ye", "a",
  "etmek", "istiyorum", "lutfen", "b002", "mersis", "d"]);

/**
 * Catalog keywords that are also everyday words. "Acil çağrı" is not ÇAĞRI
 * GIDA. They count only when the message contains nothing else of substance.
 */
const EVERYDAY_KEYWORDS = new Set(["aero", "aktif", "bilgi", "black", "br", "cagri", "calik", "capitol", "care", "diamond", "dogal",
  "elmas", "est", "event", "fd", "furkan", "gap", "happy", "hatip", "hiz", "horizon", "huzur", "infinity", "ins", "integral",
  "kale", "kapital", "karaca", "korkmaz", "kultur", "life", "mesa", "mobil", "money", "ms", "mutlu", "network", "norma", "nur",
  "onder", "ortaklar", "porter", "resound", "sahin", "sevil", "seyma", "sigma", "sigorta", "sini", "soylu", "tag", "trend",
  "yerli", "zip"]);

/**
 * Everyday words and brands outside the catalog. They must not be "corrected"
 * into a firm: OKEY is one key away from OLEY, AKBANK is close to AKBATI.
 * They still reach the model, which can judge them in context.
 */
const NOT_A_TYPO = new Set(["acil", "ad", "adim", "adres", "akbank", "a101", "al", "almak", "alo", "ama", "anket", "atm", "avukat", "ay",
  "bagis", "bahis", "bana", "bank", "banka", "basim", "bebek", "ben", "beni", "benim", "bim", "bin", "bir", "biz", "bol", "borc", "boyner",
  "bu", "bugun", "cekilis", "civil", "cok", "com", "cop", "dag", "daha", "degil", "digital", "dijital", "deniz", "denizbank", "destek", "dogrula",
  "dogrulama", "ebeni", "emekli", "engelli", "enpara", "et", "etme", "etmeyin", "evet", "evim", "fatura", "finansbank", "fis",
  "fly", "garanti", "gel", "genc", "geri", "gerek", "gol", "guzel", "hala", "halkbank", "hayir", "hepsiburada", "hesap", "hic",
  "hos", "hummel", "iade", "iddaa", "iddia", "indirim", "ing", "inter", "isim", "istemiyorum", "izin", "kampanya", "kargo", "kart",
  "kazandiniz", "kod", "kotu", "kredi", "kiredi", "kiradi", "lazim", "maas", "mac", "maci", "istanbul", "istem", "kupon", "makromarket", "mart", "merhaba", "mesaj", "migros",
  "musteri", "nakit", "nasil", "ne", "neden", "nike", "adidas", "numara", "numaram", "ok", "okay", "okey", "olay", "olmasin", "pazarlama", "sns", "tog", "togg", "yardim", "olur", "on",
  "onay", "ozen", "para", "param", "ptt", "puan", "puani", "saat", "sag", "sakarya", "selam", "siparis", "sifre", "sok", "son", "sorun",
  "tak", "taksit", "talebi", "tam", "tamam", "tas", "teb", "tesekkur", "tesekkurler", "tl", "togg", "trendyol", "turkcell", "turkiye",
  "url", "vakifbank", "var", "ver", "vodafone", "web", "yag", "yanlis", "yapikredi", "yeri", "yok", "yol", "ziraat"]);

const KEYBOARD_ROWS = ["qwertyuıopğü", "asdfghjklşi", "zxcvbnmöç"];
const adjacentKeys = new Set<string>();
const pairKey = (a: string, b: string) => a < b ? a + b : b + a;
KEYBOARD_ROWS.forEach((row, r) => [...row].forEach((key, c) => {
  const near = [row[c + 1], KEYBOARD_ROWS[r + 1]?.[c], KEYBOARD_ROWS[r + 1]?.[c - 1]];
  for (const other of near) if (other && key !== "ğ" && other !== "ğ") adjacentKeys.add(pairKey(foldText(key), foldText(other)));
}));
/** Characters people swap because they look or sound alike. */
const confusable = new Set(["o0", "i1", "il", "l1", "s5", "sz", "ck", "kq", "gq", "cs", "cg", "cz", "gk", "bp", "dt", "mn", "vw", "uv", "iy",
  "kx", "fv", "b8", "ou", "ei", "ae", "ij", "07", "i7"].map(pair => pairKey(pair[0], pair[1])));
const VOWELS = new Set("aeiou");

function substitutionCost(typed: string, accepted: string): number {
  let best = 1;
  for (const letter of accepted) {
    if (letter === typed) return 0;
    const key = pairKey(letter, typed);
    if (confusable.has(key)) best = Math.min(best, 0.5);
    else if (adjacentKeys.has(key)) best = Math.min(best, 0.6);
    else if (VOWELS.has(letter) && VOWELS.has(typed)) best = Math.min(best, 0.7);
  }
  return best;
}

/** A keyword as the letters accepted at each position, e.g. LC[WV] → ["l","c","wv"]. */
type Form = readonly string[];

const OTHER = 127;
const codeOf = (letter: string) => Math.min(letter.charCodeAt(0), OTHER);
const letterTables = new Map<string, Float64Array>();

/** Substitution cost of every ASCII character against one set of letters. */
function letterTable(accepted: string): Float64Array {
  let table = letterTables.get(accepted);
  if (!table) {
    table = Float64Array.from({ length: OTHER + 1 }, (_, code) =>
      code === OTHER ? 1 : substitutionCost(String.fromCharCode(code), accepted));
    letterTables.set(accepted, table);
  }
  return table;
}

const missingCost = (form: Form, j: number) => form[j] === form[j - 1] ? 0.3 : VOWELS.has(form[j][0]) ? 0.6 : 0.85;

function extraCost(typed: string, i: number): number {
  const letter = typed[i];
  if (letter === typed[i - 1]) return 0.3;
  // "FLO>" is what the SMS asks for. ">" is commonly retyped as the letter G.
  if (letter === "g" && (i === 0 || i === typed.length - 1)) return 0.5;
  if (VOWELS.has(letter)) return 0.6;
  const slipped = [typed[i - 1], typed[i + 1]].some(next => next && adjacentKeys.has(pairKey(letter, next)));
  return slipped ? 0.6 : 0.85;
}

const consonantCache = new Map<string, string>();
function consonants(text: string): string {
  let sorted = consonantCache.get(text);
  if (sorted === undefined) {
    // Message text is unbounded input, so do not let the cache grow forever.
    if (consonantCache.size > 20_000) consonantCache.clear();
    consonantCache.set(text, sorted = [...text].filter(letter => !VOWELS.has(letter)).sort().join(""));
  }
  return sorted;
}

const startsWithForm = (typed: string, form: Form) => {
  for (let i = 0; i < typed.length; i++) if (!form[i].includes(typed[i])) return false;
  return true;
};

/**
 * Edit distance whose costs follow typing mistakes instead of counting edits.
 * Returns Infinity as soon as the result cannot stay within `limit`.
 */
export function typingCost(typed: string, form: Form, limit = Infinity): number {
  const rows = typed.length;
  const cols = form.length;
  const gap = cols - rows;
  // A cut-off keyword ("PENT", "OZTI") is likelier than an unrelated typo.
  const cutOff = gap > 0 && (rows >= 4 || (rows === 3 && gap === 1)) && startsWithForm(typed, form)
    ? 0.3 + 0.15 * gap : Infinity;
  if (Math.abs(gap) * 0.3 > limit) return cutOff;
  const missing = form.map((_, j) => missingCost(form, j));
  const tables = form.map(letterTable);
  const width = cols + 1;
  // Three rolling rows: a transposition looks two rows back.
  let earlier = new Float64Array(width);
  let previous = new Float64Array(width);
  let row = new Float64Array(width);
  for (let j = 1; j <= cols; j++) previous[j] = previous[j - 1] + missing[j - 1];
  for (let i = 1; i <= rows; i++) {
    const extra = extraCost(typed, i - 1);
    const code = codeOf(typed[i - 1]);
    const before = i > 1 ? codeOf(typed[i - 2]) : 0;
    row[0] = previous[0] + extra;
    let lowest = row[0];
    for (let j = 1; j <= cols; j++) {
      const swap = tables[j - 1][code];
      let cost = previous[j - 1] + swap + (swap && i === 1 && j === 1 ? 0.15 : 0);
      const added = previous[j] + extra;
      if (added < cost) cost = added;
      const dropped = row[j - 1] + missing[j - 1];
      if (dropped < cost) cost = dropped;
      if (i > 1 && j > 1 && tables[j - 2][code] === 0 && tables[j - 1][before] === 0) {
        const swapped = earlier[j - 2] + 0.6;
        if (swapped < cost) cost = swapped;
      }
      row[j] = cost;
      if (cost < lowest) lowest = cost;
    }
    // One extra step because a transposition can reach back two rows.
    if (lowest - 0.6 > limit) return cutOff;
    [earlier, previous, row] = [previous, row, earlier];
  }
  let cost = Math.min(previous[cols], cutOff);
  // Right consonants in the wrong order, at most one vowel off ("YCIZO", "DMRDMK").
  if (cost > 1.15 && rows >= 5 && Math.abs(gap) <= 1 && (form[0].includes(typed[0]) || form[1].includes(typed[0]))) {
    const own = consonants(typed);
    if (own.length >= 3 && own === consonants(form.map(letters => letters[0]).join(""))) cost = 1.15;
  }
  return cost;
}

/** Positions of the keyword whose letters never occur in the typed text. */
function unmatchedLetters(typed: string, form: Form): number {
  let count = 0;
  for (const letters of form) {
    let found = false;
    for (let i = 0; i < letters.length && !found; i++) found = typed.includes(letters[i]);
    if (!found) count++;
  }
  return count;
}

/** Highest typing cost still read as the same keyword. Short codes get little room. */
function tolerance(length: number): number {
  if (length < 3) return 0;
  return [0.75, 0.95, 1.3, 1.7, 2, 2.4, 2.6][Math.min(length, 9) - 3];
}

interface Keyword {
  id: string;
  form: Form;
  text: string;
  /** Set when the firm's keyword is an opt-out command plus this core. */
  needs?: OptOut;
}

function parsePattern(pattern: string): Form {
  const form: string[] = [];
  for (const [, letters, single] of pattern.matchAll(/\[([^\]]*)\]|(.)/g)) {
    const folded = [...new Set(foldText([...(letters ?? single)].join(" ")).replaceAll(" ", ""))];
    // Classes list the encoding-safe letter first; keep digits last.
    folded.sort((a, b) => Number(/\d/.test(a)) - Number(/\d/.test(b)));
    if (folded.length) form.push(folded.join(""));
  }
  return form;
}

function stripCommand(form: Form, command: string): Form | undefined {
  return form.length > command.length && [...command].every((letter, i) => form[i].includes(letter))
    ? form.slice(command.length) : undefined;
}

function keywordsOf(customer: Customer): Keyword[] {
  const [head] = customer.name.split(/\s+----\s+/);
  const pattern = /\(([^()]*)\)\s*$/.exec(customer.name)?.[1];
  const patterned = pattern && /[%[\]]/.test(pattern) ? parsePattern(pattern) : undefined;
  const bareHead = head.replace(/\s+\([^()]*\)\s*$/, "");
  const headText = foldText(bareHead);
  const headForm = [...headText.replaceAll(" ", "")];
  const forms: Form[] = [];
  // Without a declared pattern a multi-word name stays with the exact lookup.
  if (headForm.length > 1 && (patterned || !headText.includes(" "))) forms.push(headForm);
  if (patterned && patterned.length > 1) forms.push(patterned);
  // People also write the company itself: AKTIF is reached as AKTIFBANK.
  for (const part of customer.name.split(/\s+----\s+/).slice(1)) {
    const company = foldText(part.replace(/\s+\([^()]*\)\s*$/, "")).replace(/( a s| ltd| sti| anonim sirketi)+$/, "");
    if (/^[a-z]+( [a-z]+)?$/.test(company) && company.length >= (company.includes(" ") ? 9 : 6)) {
      forms.push([...company.replace(" ", "")]);
    }
  }
  const compact = headForm.join("");
  const prefix = (["red", "iptal", "stop"] as const).find(word => compact.startsWith(word) && compact.length > word.length + 1);
  const suffix = /^([a-z]{2,})iptal$/.test(compact);
  const seen = new Set<string>();
  return forms.flatMap((form): Keyword[] => {
    let core = form;
    let needs: OptOut | undefined;
    const variants: Keyword[] = [];
    if (prefix) {
      core = stripCommand(form, prefix) ?? form;
      needs = prefix;
    } else if (suffix) {
      core = form.slice(0, -5);
      needs = "iptal";
      // "ONITAL" is one mistyped word, so the full code stays matchable too.
      variants.push({ id: customer.acntEuId, form, text: compact });
    } else {
      // `SMS% RET>FLO%` declares the command in front of the keyword FLO.
      core = stripCommand(core, "sms") ?? core;
      const rest = stripCommand(core, "red");
      if (rest && !compact.startsWith("re")) core = rest;
    }
    const text = core.map(letters => letters[0]).join("");
    const key = core.join("|") + needs;
    if (core.length < 2 || seen.has(key)) return [];
    seen.add(key);
    return [...variants, { id: customer.acntEuId, form: core, text, needs }];
  });
}

export interface CatalogAccount {
  /** 1-based catalog number of the account's first row. */
  index: number;
  id: string;
  keywords: string[];
  companies: string[];
}

/**
 * One entry per account. The raw catalog repeats an account for every spelling
 * and sub-brand (FLO has 50 rows), which hides the real choices from a model.
 */
export function catalogAccounts(customers: Customer[]): CatalogAccount[] {
  const accounts = new Map<string, CatalogAccount>();
  customers.forEach((customer, i) => {
    const account = accounts.get(customer.acntEuId) ??
      { index: i + 1, id: customer.acntEuId, keywords: [], companies: [] };
    accounts.set(customer.acntEuId, account);
    const [head, ...rest] = customer.name.replace(/\s+\([^()]*[%[\]][^()]*\)\s*$/, "").split(/\s+----\s+/);
    const texted = keywordsOf(customer).map(keyword => (keyword.needs === "iptal" || !keyword.needs ? "" : keyword.needs) + keyword.text);
    const known = new Set(account.keywords.map(word => foldText(word).replaceAll(" ", "")));
    // Show the code people really text when it differs from the row's label.
    for (const word of [head, ...texted.filter(text => text.length > 2 && !foldText(rest.join(" ")).replaceAll(" ", "").includes(text)).map(text => text.toUpperCase())]) {
      const key = foldText(word).replaceAll(" ", "");
      if (key && !known.has(key)) {
        known.add(key);
        account.keywords.push(word);
      }
    }
    const company = rest.join(" ").trim();
    if (company && !account.companies.includes(company)) account.companies.push(company);
  });
  return [...accounts.values()];
}

export interface KeywordCandidate {
  id: string;
  field: MatchField;
  /** Folded message text that was compared, without spaces. */
  term: string;
  /** Catalog keyword it resembles. */
  keyword: string;
  /** 0 = identical, 1 = the least similar text still accepted. */
  distance: number;
  /** Everyday word that stands alone, so it is plausible but not certain. */
  weak: boolean;
}

export interface KeywordAnalysis {
  /** Best candidates. More than one account means the text is ambiguous. */
  best: KeywordCandidate[];
  /** Looser look-alikes, offered to the model as hints only. */
  near: KeywordCandidate[];
  /** Many words of substance: free text rather than a keyword command. */
  prose: boolean;
  hasCommand: boolean;
}

interface Unit { term: string; field: MatchField; parts: number }

/** Split "RETGFLO" or "FLORET" into command and keyword. */
function detach(token: string): { rest: string; command: OptOut } | undefined {
  const lead = /^(?:sms)?(ret|red|iptal|cikis)(?=.{3})g?(.{2,})$/.exec(token);
  if (lead) return { rest: lead[2], command: OPT_OUT_WORDS.get(lead[1])! };
  const tail = /^(.{2,}?)g?(ret|red|iptal)$/.exec(token);
  return tail ? { rest: tail[1], command: OPT_OUT_WORDS.get(tail[2])! } : undefined;
}

/**
 * The part of a message that names a firm, used as the key of the firm memory.
 * "RET:ycizo", "ycizo iptal" and "YCIZO" share the key "ycizo". Returns nothing
 * for a bare command, for numbers alone and for free text, because remembering
 * those would pull unrelated messages to one firm.
 */
export function messageKey(fields: string[]): { key: string; text: string } | undefined {
  let command: OptOut | undefined;
  let words: string[] = [];
  for (const token of fields.flatMap(field => foldText(field).split(" "))) {
    if (!token) continue;
    const found = OPT_OUT_WORDS.get(token) ?? (/^smsre[td]$/.test(token) ? "red" : undefined);
    if (found) command ??= found;
    else if (!FILLERS.has(token)) words.push(token);
  }
  // A phone number can be split over words and fields, so digits count together.
  const digits = () => words.join("").replace(/\D/g, "").length;
  if (digits() >= 7) words = words.filter(word => /\D/.test(word));
  if (digits() >= 7) return undefined;
  const compact = words.join("");
  if (compact.length < 2 || compact.length > 48 || words.length > 5 || !/\p{L}/u.test(compact)) return undefined;
  // "ON" is an ordinary word on its own, but ON İPTAL names a bank.
  if (compact.length === 2 && command) words.push(command === "red" ? "ret" : command);
  return { key: words.join(""), text: words.join(" ").toUpperCase() };
}

export function isEverydayKeyword(term: string): boolean {
  return EVERYDAY_KEYWORDS.has(term);
}

export function buildKeywordMatcher(customers: Customer[]): (item: UnmatchedItem) => KeywordAnalysis {
  const keywords = new Map<string, Keyword>();
  for (const customer of customers) {
    for (const keyword of keywordsOf(customer)) {
      keywords.set(JSON.stringify([keyword.id, keyword.form, keyword.needs]), keyword);
    }
  }
  const byLength = new Map<number, Keyword[]>();
  for (const keyword of keywords.values()) {
    byLength.set(keyword.form.length, [...(byLength.get(keyword.form.length) ?? []), keyword]);
  }
  type Similar = { keyword: Keyword; distance: number };
  const identical = (term: string): Similar[] => (byLength.get(term.length) ?? [])
    .filter(keyword => startsWithForm(term, keyword.form)).map(keyword => ({ keyword, distance: 0 }));
  const cache = new Map<string, Similar[]>();
  /** Every catalog keyword within 1.6 times the accepted distance, closest first. */
  const similar = (term: string) => {
    const cached = cache.get(term);
    if (cached) return cached;
    const found = identical(term);
    for (const [length, group] of byLength) {
      const limit = tolerance(Math.floor((length + term.length) / 2));
      if (!limit || (term.length - length) * 0.3 > limit * 1.6) continue;
      for (const keyword of group) {
        if (length > term.length + 4 && !startsWithForm(term, keyword.form)) continue;
        if (unmatchedLetters(term, keyword.form) * 0.5 > limit * 1.6) continue;
        const cost = typingCost(term, keyword.form, limit * 1.6);
        if (cost > 0 && cost <= limit * 1.6) found.push({ keyword, distance: cost / limit });
      }
    }
    found.sort((a, b) => a.distance - b.distance);
    cache.set(term, found);
    return found;
  };

  return item => {
    const commands = new Set<OptOut>();
    const content: Unit[] = [];
    for (const field of ["keyword1", "keyword2", "msgContent"] as const) {
      for (const token of foldText(item[field] ?? "").split(" ")) {
        if (!token) continue;
        const command = OPT_OUT_WORDS.get(token);
        if (command) commands.add(command);
        else if (/^smsre[td]$/.test(token)) commands.add("red");
        else if (!FILLERS.has(token) && /\p{L}/u.test(token)) {
          const split = detach(token);
          // The whole token wins when it is itself a keyword, as in EDENRED.
          if (split && !similar(token).some(hit => hit.distance <= 0.6 && !hit.keyword.needs)) {
            commands.add(split.command);
            content.push({ term: split.rest, field, parts: 1 });
          } else content.push({ term: token, field, parts: 1 });
        } else if (/^\d{1,3}$/.test(token) && content.length) {
          // Kept only for joined codes such as "QNB 5GR" or "KART 27".
          content.push({ term: token, field, parts: 0 });
        }
      }
    }
    const words = content.filter(unit => unit.parts > 0);
    // Without a command, three words already read as a sentence.
    const prose = words.length > (commands.size ? 3 : 2);
    const units = [...words];
    for (let start = 0; start < content.length; start++) {
      for (let size = 2; size <= (prose ? 2 : 3) && start + size <= content.length; size++) {
        const slice = content.slice(start, start + size);
        const term = slice.map(unit => unit.term).join("");
        if (!prose || term.length >= 6) units.push({ term, field: slice[0].field, parts: size });
      }
    }
    // The two keywords as one word: "EDEN" + "RED" is EDENRED, not a command.
    const joined = foldText((item.keyword1 ?? "") + (item.keyword2 ?? "")).replaceAll(" ", "");
    if (words.length === 1 && item.keyword2?.trim() && identical(joined).length) {
      units.push({ term: joined, field: "keyword1", parts: 2 });
    }

    const scored: (KeywordCandidate & { parts: number })[] = [];
    const alone = words.length === 1;
    for (const unit of units) {
      if (unit.term.length < 2 || unit.term.length > 32) continue;
      const everyday = EVERYDAY_KEYWORDS.has(unit.term);
      const plainWord = NOT_A_TYPO.has(unit.term);
      // Everyday words mean the firm only next to a command or on their own.
      if (everyday && !alone) continue;
      // Free text is matched literally. Correcting ordinary words invents firms.
      for (const { keyword, distance } of prose || unit.parts > 2 ? identical(unit.term) : similar(unit.term)) {
        if (keyword.needs && !commands.has(keyword.needs)) continue;
        if (distance > 0) {
          if (plainWord || everyday || (keyword.needs && distance > 0.6)) continue;
          if (unit.field === "msgContent" && !commands.size && unit.term.length < 6) continue;
          // Two or three letters say little inside a longer message.
          if (Math.min(unit.term.length, keyword.form.length) < 4 && !alone) continue;
          if (unit.parts > 1 && distance > 0.8) continue;
          // The head SIGORTA is a label. Only its exact text may count, and only alone.
          if (EVERYDAY_KEYWORDS.has(keyword.text) && !alone) continue;
          // COD... rows are internal codes that sit close to real brands.
          if (/^cod(?!ec)/.test(keyword.text) && distance > 0.3) continue;
        } else if (plainWord && !keyword.needs) continue;
        else if (unit.term.length === 2 && !commands.size) continue;
        scored.push({ id: keyword.id, field: unit.field, term: unit.term, keyword: keyword.text, distance,
          weak: everyday && !commands.size, parts: unit.parts });
      }
    }
    // Longer exact text is more specific: SIGORTAYERI beats SIGORTA.
    scored.sort((a, b) => a.distance - b.distance || b.term.length - a.term.length);
    const [top] = scored;
    const best = !top || top.distance > 1 ? [] : scored.filter(candidate => top.distance === 0
      ? candidate.distance === 0 && (candidate.term === top.term || !top.term.includes(candidate.term))
      : candidate.distance <= Math.min(1.15, top.distance + 0.2));
    const unique = (list: typeof scored) => [...new Map([...list].reverse().map(hit => [hit.id, hit])).values()].reverse()
      .map(({ parts: _parts, ...hit }) => hit);
    return { best: unique(best), near: unique(scored).slice(0, 5), prose, hasCommand: commands.size > 0 };
  };
}
