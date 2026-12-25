import { Router, type Response } from "express";
import { FirmMemory, MemoryInputError, type LearnInput, type MemorySource } from "./memory.js";

const SOURCES: MemorySource[] = ["approved", "corrected", "manual"];
const MAX_BATCH = 10_000;

/**
 * Opened on first use. A damaged or locked file must not stop categorization,
 * so callers that only read suggestions use `memoryOrNull`.
 */
let shared: FirmMemory | undefined;
export const openMemory = () => shared ??= new FirmMemory();
export function memoryOrNull(): FirmMemory | null {
  try {
    return openMemory();
  } catch (error) {
    console.error("[memory] unavailable, continuing without it:", error);
    return null;
  }
}

/** CRUD for the firm memory. The extension is the only client. */
export function memoryRoutes(memory: () => FirmMemory = openMemory): Router {
  const router = Router();
  const handle = (res: Response, work: () => unknown) => {
    try {
      const result = work();
      if (result === undefined) res.status(404).json({ error: "Kayıt bulunamadı. Liste değişmiş olabilir." });
      else res.json(result);
    } catch (error) {
      if (error instanceof MemoryInputError) res.status(400).json({ error: error.message });
      else {
        console.error("[memory] failed:", error);
        res.status(500).json({ error: "Firma hafızası açılamadı veya yazılamadı." });
      }
    }
  };
  router.get("/", (_req, res) => handle(res, () => ({ entries: memory().list() })));
  router.post("/", (req, res) => handle(res, () => memory().add(req.body?.text, req.body?.accountEuId, req.body?.accountName)));
  router.post("/learn", (req, res) => handle(res, () => {
    const decisions = req.body?.decisions as LearnInput[] | undefined;
    if (!Array.isArray(decisions) || decisions.length > MAX_BATCH || !decisions.every(d => d?.item && SOURCES.includes(d.source))) {
      throw new MemoryInputError("Geçersiz karar listesi.");
    }
    return memory().learn(decisions);
  }));
  router.post("/remove", (req, res) => handle(res, () => {
    const ids = req.body?.ids as unknown;
    if (!Array.isArray(ids) || ids.length > MAX_BATCH || !ids.every(Number.isInteger)) throw new MemoryInputError("Geçersiz kayıt listesi.");
    return { removed: memory().remove(ids as number[]) };
  }));
  router.put("/:id", (req, res) => handle(res, () => {
    const { text, accountEuId, accountName, source } = (req.body ?? {}) as Record<string, unknown>;
    if (source !== undefined && !SOURCES.includes(source as MemorySource)) throw new MemoryInputError("Geçersiz kaynak.");
    return memory().update(Number(req.params.id), {
      ...(text === undefined ? {} : { text: text as string }),
      ...(accountEuId === undefined ? {} : { accountEuId: accountEuId as string, accountName: accountName as string }),
      ...(source === undefined ? {} : { source: source as MemorySource }),
    });
  }));
  return router;
}
