import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import cors from "cors";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { classifyLocally } from "./prompts.js";
import { categorize } from "./categorize.js";
import { categorizeWithCodex, getCodexModels } from "./categorize-codex.js";
import { categorizeWithClaude, CLAUDE_EFFORTS, CLAUDE_MODELS, getClaudeStatus } from "./categorize-claude.js";
import { memoryOrNull, memoryRoutes } from "./memory-routes.js";
import type {
  CategorizeRequest,
  ItemMatch,
} from "./types.js";

const PORT = Number(process.env.PORT ?? 8787);
const DEFAULT_PROVIDER = process.env.AI_PROVIDER?.trim() || "claude";
if (!["claude", "minimax", "codex"].includes(DEFAULT_PROVIDER)) {
  throw new Error(`unsupported AI_PROVIDER: ${DEFAULT_PROVIDER}`);
}

function formatContextWindow(tokens: number): string {
  return tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 2 })}M bağlam`
    : `${(tokens / 1_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K bağlam`;
}

// Verified against the current provider model references. Keep unknown future
// catalog entries unlabelled until their context size is confirmed.
const OPENAI_CONTEXT_WINDOWS: Record<string, number> = {
  "gpt-6.1-sol": 1_050_000,
  "gpt-6-astra": 1_050_000,
  "gpt-6-sol": 1_050_000,
  "gpt-6-luna": 1_050_000,
  "gpt-5.6-sol": 1_050_000,
  "gpt-5.6-terra": 1_050_000,
  "gpt-5.6-luna": 1_050_000,
};

// Keep the MiniMax picker scoped to the models supported by this proxy.
const MINIMAX_MODELS = [
  {
    id: "MiniMax-M3.1-Flash-Preview",
    label: `MiniMax · M3.1 Flash Preview · ${formatContextWindow(1_000_000)}`,
    contextWindowTokens: 1_000_000,
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "max",
  },
  { id: "MiniMax-M3", label: `MiniMax · M3 · ${formatContextWindow(1_000_000)}`, contextWindowTokens: 1_000_000, recommended: true },
  { id: "MiniMax-M2.7-highspeed", label: `MiniMax · M2.7 Highspeed · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
  { id: "MiniMax-M2.7", label: `MiniMax · M2.7 · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
  { id: "MiniMax-M2.5-highspeed", label: `MiniMax · M2.5 Highspeed · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
  { id: "MiniMax-M2.5", label: `MiniMax · M2.5 · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
  { id: "MiniMax-M2.1-highspeed", label: `MiniMax · M2.1 Highspeed · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
  { id: "MiniMax-M2.1", label: `MiniMax · M2.1 · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
  { id: "MiniMax-M2", label: `MiniMax · M2 · ${formatContextWindow(204_800)}`, contextWindowTokens: 204_800 },
];

const client = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null;
const configuredCodexModel = process.env.CODEX_MODEL?.trim();
const codexModelId = (slug: string) => `codex:${slug}`;
const claudeModelId = (slug: string) => `claude:${slug}`;
const defaultModel = DEFAULT_PROVIDER === "claude"
  ? claudeModelId(process.env.CLAUDE_MODEL?.trim() || CLAUDE_MODELS[0].slug)
  : DEFAULT_PROVIDER === "codex"
  ? codexModelId(configuredCodexModel || "gpt-6.1-sol")
  : process.env.PROXY_DEFAULT_MODEL ?? "MiniMax-M3";

const app = express();
app.use(express.json({ limit: "8mb" }));

const allowed = (process.env.PROXY_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      // No Origin header (curl, server-to-server): allow.
      if (!origin) return cb(null, true);
      if (allowed.length === 0 || allowed.includes("*")) return cb(null, true);
      const ok = allowed.some((pattern) => matchOrigin(pattern, origin));
      cb(ok ? null : new Error(`origin not allowed: ${origin}`), ok);
    },
  }),
);

function matchOrigin(pattern: string, origin: string): boolean {
  // tiny glob: * matches anything except '/', so chrome-extension://* covers any ext id.
  if (!pattern.includes("*")) return pattern === origin;
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]+");
  return new RegExp(`^${escaped}$`).test(origin);
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, provider: "mixed", defaultProvider: DEFAULT_PROVIDER });
});

app.get("/models", async (_req, res) => {
  const [claude, codexModels] = await Promise.all([
    getClaudeStatus(),
    getCodexModels().catch((err: unknown) => {
      // Codex is optional. A broken install must not hide the other models.
      if ((err as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") console.warn("[models] Codex unavailable:", err);
      return [];
    }),
  ]);
  const models = [
    ...(claude.installed ? CLAUDE_MODELS.map((model) => ({
      id: claudeModelId(model.slug),
      label: `Claude aboneliği · ${model.displayName}${claude.loggedIn ? "" : " · giriş gerekli (claude auth login)"}`,
      reasoningEfforts: CLAUDE_EFFORTS,
      defaultReasoningEffort: "low",
      ...(claudeModelId(model.slug) === defaultModel ? { recommended: true } : {}),
    })) : []),
    ...MINIMAX_MODELS,
    ...codexModels.map((model) => {
      const contextWindowTokens = OPENAI_CONTEXT_WINDOWS[model.slug];
      const defaultReasoningEffort = model.slug === "gpt-6-luna" && model.reasoningEfforts.includes("low")
        ? "low" : model.defaultReasoningEffort;
      return {
        id: codexModelId(model.slug),
        label: `ChatGPT aboneliği · ${model.displayName}${contextWindowTokens ? ` · ${formatContextWindow(contextWindowTokens)}` : " · bağlam uzunluğu doğrulanmadı"}`,
        reasoningEfforts: model.reasoningEfforts,
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
        ...(contextWindowTokens ? { contextWindowTokens } : {}),
        ...(model.slug === (configuredCodexModel || "gpt-6.1-sol") ? { recommended: true } : {}),
      };
    }),
  ];
  const selectedDefault = models.some((model) => model.id === defaultModel)
    ? defaultModel
    : DEFAULT_PROVIDER === "codex" && codexModels[0]
      ? codexModelId(codexModels[0].slug)
      : "MiniMax-M3";
  res.json({
    default: selectedDefault,
    provider: "mixed",
    models,
  });
});

app.use("/memory", memoryRoutes());

// /categorize streams Server-Sent Events so the extension UI sees
// per-batch progress instead of waiting silently for the entire
// multi-batch run to complete. Events:
//   event: batch-start    data: { i, total, size }
//   event: batch-done     data: { i, total, matches, accumulated }
//   event: batch-timeout  data: { i, total, timeoutMs, consecutiveTimeouts }
//   event: done           data: { model, batches, items, matches, partial?, failedBatches? }
//   event: error          data: { error }
//   comment lines (": heartbeat ...") keep the connection warm.
//
// Note: `batch-done` ships the FULL matches array (not just a count) so the
// extension can persist each completed batch incrementally. Previously the
// payload was `{ i, total, matches: matches.length, accumulated }` and the
// extension only had access to the matches at the terminal `done` event —
// so any timeout / error in the middle of the run discarded all earlier
// batches. See `docs/SAFETY-CONTRACT.md` §3 (operator never loses data).
app.post(["/categorize", "/categorize/local"], async (req: Request, res: Response) => {
  const body = req.body as CategorizeRequest;
  if (!body || !Array.isArray(body.items) || !Array.isArray(body.customers)) {
    res.status(400).json({ error: "items[] and customers[] are required" });
    return;
  }
  if (body.items.length === 0) {
    res.status(400).json({ error: "items[] is empty" });
    return;
  }

  if (body.protocolVersion !== 2) {
    res.status(409).json({ error: "Eklentiyi güncelleyin. İşlem bazında sonuç doğrulaması gerekli." });
    return;
  }

  // SSE headers
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // nginx: disable buffering
  res.flushHeaders?.();

  // Detect a real client disconnect: Node 18+ fires `req.on("close")`
  // eagerly on keep-alive sockets (right after the body is read), which
  // doesn't actually mean the client is gone. Instead, listen on `res.on
  // ("close")`, which only fires once the underlying socket is closed in
  // both directions. We also short-circuit writes when `res.writableEnded`
  // is true, since by then there's nobody listening.
  const disconnect = new AbortController();
  let clientGone = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      clientGone = true;
      disconnect.abort();
    }
  });

  const write = (event: string, data: unknown) => {
    if (clientGone || res.writableEnded) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    try {
      res.write(payload);
    } catch {
      // Socket is dead — flip the flag so the rest of the run short-circuits.
      clientGone = true;
      return;
    }
    // Best-effort flush so the chunk reaches the client before the
    // connection closes — without this, the error path that ends the
    // response immediately can lose its `error` event.
    const maybeFlush = (res as unknown as { flush?: () => void }).flush;
    if (typeof maybeFlush === "function") {
      try {
        maybeFlush.call(res);
      } catch {
        /* compression middleware or older Node may not support flush */
      }
    }
  };

  // Heartbeat every 15s — keeps proxies / browsers from killing the
  // connection while a long model batch is in flight.
  const heartbeat = setInterval(() => {
    if (clientGone || res.writableEnded) return;
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
      const maybeFlush = (res as unknown as { flush?: () => void }).flush;
      if (typeof maybeFlush === "function") maybeFlush.call(res);
    } catch {
      /* socket closed mid-write — catch block below will fire */
    }
  }, 15_000);

  try {
    const allMatches: ItemMatch[] = [];
    let lastTotal = 0;

    let partial = false;
    let failedBatches: Array<{ batchIndex: number; error: string }> | undefined;

    // The operator's own decisions come first. Only unknown texts are analyzed.
    const memory = memoryOrNull();
    const recalled = memory?.recall(body.items, body.customers) ?? new Map<number, ItemMatch>();
    // Sent as an extra first batch, which shifts the numbers of the real ones.
    const shift = recalled.size ? 1 : 0;

    const request: CategorizeRequest = {
      items: body.items.filter((item) => !recalled.has(item.transactionId)),
      customers: body.customers,
      model: body.model,
      reasoningEffort: body.reasoningEffort,
      detailedReview: body.detailedReview === true,
      overrides: body.overrides ?? [],
      confirmed: memory?.examples(),
    };
    const progress = {
      signal: disconnect.signal,
      onBatchStart: (i: number, total: number, size: number) => {
        lastTotal = total + shift;

        write("batch-start", { i: i + shift, total: lastTotal, size });
      },
      onBatchDone: (i: number, total: number, matches: ItemMatch[]) => {
        allMatches.push(...matches);
        write("batch-done", {
          i: i + shift,
          total: total + shift,
          matches,                          // full ItemMatch[] — see header comment
          accumulated: allMatches.length,
        });
      },
      onBatchTimeout: (
        i: number,
        total: number,
        timeoutMs: number,
        consecutiveTimeouts: number,
      ) => {
        write("batch-timeout", { i: i + shift, total: total + shift, timeoutMs, consecutiveTimeouts });
      },
    };

    if (req.path === "/categorize/local") {
      progress.onBatchStart(0, 1, request.items.length);
      const matches = [...recalled.values(), ...classifyLocally(request.items, request.customers, request.overrides ?? [])];
      progress.onBatchDone(0, 1, matches);
      write("done", { model: "yerel", batches: 1, items: matches.length, matches });
      return;
    }
    const known = [...recalled.values()];
    if (known.length) {
      write("batch-start", { i: 0, total: 1, size: known.length });
      allMatches.push(...known);
      write("batch-done", { i: 0, total: 1, matches: known, accumulated: known.length });
    }
    if (!request.items.length) {
      write("done", { model: "hafıza", batches: 1, items: known.length, matches: known });
      return;
    }
    const selectedModel = request.model ?? defaultModel;
    const [, cli, slug] = /^(claude|codex):(.+)$/.exec(selectedModel) ?? [];
    const routedRequest = { ...request, model: slug ?? selectedModel };
    if (!cli && !client) {
      throw new Error("MiniMax is selected, but ANTHROPIC_API_KEY is not configured in the AI proxy.");
    }
    const result = cli === "claude"
      ? await categorizeWithClaude(routedRequest, progress)
      : cli === "codex"
      ? await categorizeWithCodex(routedRequest, progress)
      : await categorize(client!, routedRequest, progress);

    partial = result.partial ?? false;
    failedBatches = result.failedBatches;

    write("done", {
      model: result.model,
      batches: lastTotal,
      items: body.items.length,
      matches: [...known, ...result.matches],
      partial,
      ...(failedBatches ? { failedBatches } : {}),
    });
  } catch (err) {
    const isAbort =
      (err as { name?: string })?.name === "AbortError" ||
      (err instanceof Error && err.message.toLowerCase().includes("aborted"));
    if (isAbort) {
      console.warn("[categorize] client disconnected, aborting");
      // Client is already gone — no need to write an error event.
    } else {
      console.error("[categorize] failed:", err);
      write("error", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    clearInterval(heartbeat);
    // Defer end() so the error event above has time to flush over the
    // wire before the connection closes. Without this, the extension
    // can see `batch-start` arrive and then hang waiting for batch-done
    // that already fired into a discarded buffer.
    setImmediate(() => {
      if (!res.writableEnded) res.end();
    });
  }
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[express] error:", err);
  res.status(500).json({ error: err.message });
});

// Loopback only. The firm memory has no login, so the network must not reach it.
app.listen(PORT, process.env.PROXY_HOST ?? "127.0.0.1", () => {
  console.log(`[hatali-proxy] listening on http://localhost:${PORT}`);
  console.log(`[hatali-proxy] default provider: ${DEFAULT_PROVIDER}`);
  console.log(`[hatali-proxy] MiniMax base URL: ${process.env.ANTHROPIC_BASE_URL ?? "(default Anthropic)"}`);
  console.log(`[hatali-proxy] default model: ${defaultModel}`);
  console.log(`[hatali-proxy] allowed origins: ${allowed.join(", ") || "(none)"}`);
});
