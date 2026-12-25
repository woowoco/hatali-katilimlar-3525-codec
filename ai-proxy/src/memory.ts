import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { messageKey } from "./matcher.js";
import { maskNumbers } from "./prompts.js";
import { CODEC_ACCOUNT_EU_ID } from "./types.js";
import type { ConfirmedText, Customer, ItemMatch, MatchField, UnmatchedItem } from "./types.js";

/**
 * Firm memory: the operator's own text → firm decisions, in a local SQLite file.
 *
 * It only produces suggestions, like every other source. It never charges and
 * holds no session id or phone number. Each key belongs to exactly one firm, so
 * the newest decision replaces the older one instead of competing with it.
 */

// Vite cannot resolve prefix-only builtins, so tests need require().
const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** approved = charged by the operator, corrected = reassigned, manual = typed in the memory page. */
export type MemorySource = "approved" | "corrected" | "manual";

export interface MemoryEntry {
  id: number;
  /** Compared form: no commands, spaces, diacritics or long numbers. */
  key: string;
  /** What the operator sees. */
  text: string;
  accountEuId: string;
  accountName: string;
  source: MemorySource;
  /** How many records confirmed this key. */
  uses: number;
  createdAt: string;
  updatedAt: string;
}

export interface LearnInput {
  item: Pick<UnmatchedItem, "keyword1" | "keyword2" | "msgContent">;
  accountEuId: string;
  accountName: string;
  source: MemorySource;
}

type Owner = Pick<MemoryEntry, "accountEuId" | "accountName" | "source">;

export interface LearnResult {
  /** New or moved keys. `previous` lets the UI undo the change. */
  changes: { entry: MemoryEntry; previous: Owner | null }[];
  /** Already known for this firm. */
  confirmed: number;
  /** An approval never moves a key the operator assigned on purpose. */
  kept: MemoryEntry[];
  /** Texts without a usable key: a bare "RET", only numbers, or a long message. */
  skipped: number;
}

export class MemoryInputError extends Error {}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const FIELDS = ["keyword1", "keyword2", "msgContent"] as const satisfies readonly MatchField[];
const COLUMNS = `id, key, text, account_id AS accountEuId, account_name AS accountName, source, uses,
  created_at AS createdAt, updated_at AS updatedAt`;

/** `src/` and `dist/` are siblings, so both resolve to `ai-proxy/data`. */
export const defaultMemoryPath = () => process.env.MEMORY_DB_PATH?.trim() ||
  join(dirname(fileURLToPath(import.meta.url)), "..", "data", "firma-hafizasi.db");

export class FirmMemory {
  private readonly db: DatabaseSync;

  constructor(path = defaultMemoryPath()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new sqlite.DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS firm_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        text TEXT NOT NULL,
        account_id TEXT NOT NULL,
        account_name TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('approved', 'corrected', 'manual')),
        uses INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS firm_keys_account ON firm_keys (account_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  list(): MemoryEntry[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM firm_keys ORDER BY updated_at DESC, id DESC`).all()
      .map(row => ({ ...row }) as unknown as MemoryEntry);
  }

  private find(column: "id" | "key", value: string | number): MemoryEntry | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM firm_keys WHERE ${column} = ?`).get(value);
    return row && ({ ...row } as unknown as MemoryEntry);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Remember decisions the operator made while reviewing. All or nothing. */
  learn(inputs: LearnInput[]): LearnResult {
    return this.transaction(() => {
      const result: LearnResult = { changes: [], confirmed: 0, kept: [], skipped: 0 };
      for (const { item, accountEuId, accountName, source } of inputs) {
        assertFirm(accountEuId, accountName);
        const found = keyOf(item);
        if (!found) {
          result.skipped++;
          continue;
        }
        const now = new Date().toISOString();
        const known = this.find("key", found.key);
        if (known?.accountEuId === accountEuId) {
          this.db.prepare("UPDATE firm_keys SET uses = uses + 1, account_name = ?, updated_at = ? WHERE id = ?")
            .run(accountName, now, known.id);
          result.confirmed++;
        } else if (known && source === "approved" && known.source !== "approved") {
          if (!result.kept.some(entry => entry.id === known.id)) result.kept.push(known);
        } else if (known) {
          this.db.prepare("UPDATE firm_keys SET account_id = ?, account_name = ?, source = ?, uses = 1, updated_at = ? WHERE id = ?")
            .run(accountEuId, accountName, source, now, known.id);
          result.changes.push({ entry: this.find("id", known.id)!, previous: known });
        } else {
          const { lastInsertRowid } = this.insert(found, accountEuId, accountName, source, now);
          result.changes.push({ entry: this.find("id", Number(lastInsertRowid))!, previous: null });
        }
      }
      return result;
    });
  }

  private insert(found: { key: string; text: string }, accountEuId: string, accountName: string, source: MemorySource, now: string) {
    return this.db.prepare(`INSERT INTO firm_keys (key, text, account_id, account_name, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(found.key, found.text, accountEuId, accountName, source, now, now);
  }

  /** Add a key by hand. A key that belongs to another firm is refused, not taken over silently. */
  add(text: string, accountEuId: string, accountName: string): MemoryEntry {
    assertFirm(accountEuId, accountName);
    const found = typedKey(text);
    this.assertFree(found.key);
    const { lastInsertRowid } = this.insert(found, accountEuId, accountName, "manual", new Date().toISOString());
    return this.find("id", Number(lastInsertRowid))!;
  }

  /** Rename a key, move it to another firm, or both. */
  update(id: number, change: { text?: string; accountEuId?: string; accountName?: string; source?: MemorySource }): MemoryEntry | undefined {
    const current = this.find("id", id);
    if (!current) return undefined;
    const accountEuId = change.accountEuId ?? current.accountEuId;
    const accountName = change.accountName ?? current.accountName;
    assertFirm(accountEuId, accountName);
    const found = change.text === undefined ? current : typedKey(change.text);
    if (found.key !== current.key) this.assertFree(found.key);
    this.db.prepare("UPDATE firm_keys SET key = ?, text = ?, account_id = ?, account_name = ?, source = ?, updated_at = ? WHERE id = ?")
      .run(found.key, found.text, accountEuId, accountName, change.source ?? "manual", new Date().toISOString(), id);
    return this.find("id", id);
  }

  remove(ids: number[]): number {
    return this.transaction(() => {
      const statement = this.db.prepare("DELETE FROM firm_keys WHERE id = ?");
      return ids.reduce((count, id) => count + Number(statement.run(id).changes), 0);
    });
  }

  private assertFree(key: string): void {
    const owner = this.find("key", key);
    if (owner) throw new MemoryInputError(`"${owner.text}" zaten ${owner.accountName.split(/\s+----\s+/)[0]} firmasında kayıtlı.`);
  }

  /** Suggestions for records whose text the operator has decided before. */
  recall(items: UnmatchedItem[], customers: Customer[]): Map<number, ItemMatch> {
    const entries = new Map(this.list().map(entry => [entry.key, entry]));
    const names = new Map([...customers].reverse().map(customer => [customer.acntEuId, customer.name]));
    const matches = new Map<number, ItemMatch>();
    if (!entries.size) return matches;
    for (const item of items) {
      const found = keyOf(item);
      const entry = found && entries.get(found.key);
      if (!entry) continue;
      const codec = entry.accountEuId === CODEC_ACCOUNT_EU_ID;
      const name = names.get(entry.accountEuId);
      // A firm that left the catalog cannot be charged, so it is not suggested.
      if (!codec && name === undefined) continue;
      const matchedField = FIELDS.find(field => messageKey([item[field] ?? ""])) ?? "keyword1";
      matches.set(item.transactionId, {
        transactionId: item.transactionId, matchedField, matchedValue: item[matchedField] ?? "", keywordGroup: entry.key,
        // Without an account id a record belongs to the Codec list.
        reviewStatus: codec ? "unmatched" : "suggested", suggestionSource: "memory",
        suggestedAccountEuId: codec ? null : entry.accountEuId, suggestedAccountName: codec ? null : name!,
        confidence: "high", reasoning: `Hafızadan: "${entry.text}" için senin kararın.`,
      });
    }
    return matches;
  }

  /** Recent decisions shown to the model, so it can judge similar texts alike. */
  examples(limit = 300): ConfirmedText[] {
    return this.list().slice(0, limit).map(({ text, accountEuId }) => ({ text, accountEuId }));
  }
}

function assertFirm(accountEuId: unknown, accountName: unknown): void {
  if (typeof accountEuId !== "string" || !UUID.test(accountEuId)) throw new MemoryInputError("Geçersiz firma kimliği.");
  if (typeof accountName !== "string" || !accountName.trim() || accountName.length > 500) throw new MemoryInputError("Firma adı eksik.");
}

function keyOf(item: LearnInput["item"]) {
  return messageKey(FIELDS.map(field => maskNumbers(typeof item?.[field] === "string" ? item[field] : "")));
}

function typedKey(text: unknown) {
  const found = typeof text === "string" ? messageKey([maskNumbers(text)]) : undefined;
  if (!found) {
    throw new MemoryInputError("Bu metin anahtar olamaz. RET ve İPTAL gibi komutlar, yalnız rakamlar ve uzun cümleler tek başına firma göstermez.");
  }
  return found;
}
