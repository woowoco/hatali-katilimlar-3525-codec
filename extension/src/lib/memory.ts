import type { UnmatchedItem } from "../types.js";

/**
 * Client for the firm memory, the local SQLite list kept by the AI proxy.
 * It stores text → firm decisions only. Nothing here can charge a record.
 */

export type MemorySource = "approved" | "corrected" | "manual";

export interface MemoryEntry {
  id: number;
  key: string;
  text: string;
  accountEuId: string;
  accountName: string;
  source: MemorySource;
  uses: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryChange {
  entry: MemoryEntry;
  previous: Pick<MemoryEntry, "accountEuId" | "accountName" | "source"> | null;
}

export interface LearnResult {
  changes: MemoryChange[];
  confirmed: number;
  kept: MemoryEntry[];
  skipped: number;
}

async function call<T>(proxyUrl: string, path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${proxyUrl}/memory${path}`, {
      method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("Firma hafızasına ulaşılamadı. AI proxy açık mı?");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) {
    throw new Error(data?.error ?? (res.status === 404 ? "AI proxy eski sürümde. Yeniden başlat." : `Firma hafızası yanıt vermedi (${res.status}).`));
  }
  return data as T;
}

export const listMemory = async (proxyUrl: string) => (await call<{ entries: MemoryEntry[] }>(proxyUrl, "")).entries;

export const addMemory = (proxyUrl: string, text: string, accountEuId: string, accountName: string) =>
  call<MemoryEntry>(proxyUrl, "", "POST", { text, accountEuId, accountName });

export const updateMemory = (proxyUrl: string, id: number,
  change: Partial<Pick<MemoryEntry, "text" | "accountEuId" | "accountName" | "source">>) =>
  call<MemoryEntry>(proxyUrl, `/${id}`, "PUT", change);

export const removeMemory = (proxyUrl: string, ids: number[]) =>
  call<{ removed: number }>(proxyUrl, "/remove", "POST", { ids });

/** Remember which firm the operator chose for these records. No phone number is sent. */
export function learnMatches(
  proxyUrl: string, items: readonly UnmatchedItem[], accountEuId: string, accountName: string, source: MemorySource,
): Promise<LearnResult> {
  return call<LearnResult>(proxyUrl, "/learn", "POST", {
    decisions: items.map(({ keyword1, keyword2, msgContent }) => ({
      item: { keyword1, keyword2, msgContent }, accountEuId, accountName, source,
    })),
  });
}

/** Undo a learn result: new keys go away, moved keys return to their old firm. */
export async function undoLearned(proxyUrl: string, changes: readonly MemoryChange[]): Promise<void> {
  const added = changes.filter(change => !change.previous).map(change => change.entry.id);
  if (added.length) await removeMemory(proxyUrl, added);
  for (const { entry, previous } of changes) {
    if (previous) await updateMemory(proxyUrl, entry.id, {
      accountEuId: previous.accountEuId, accountName: previous.accountName, source: previous.source,
    });
  }
}

/** Undo a deletion. The use counter starts again. */
export async function restoreMemory(proxyUrl: string, entries: readonly MemoryEntry[]): Promise<void> {
  for (const { text, accountEuId, accountName, source } of entries) {
    const { id } = await addMemory(proxyUrl, text, accountEuId, accountName);
    if (source !== "manual") await updateMemory(proxyUrl, id, { source });
  }
}
