import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  buildClaudeSystemPrompt, buildClaudeUserPrompt, categorizeWithClaude, claudeEnvironment, getClaudeStatus, type ClaudeRunner,
} from "../categorize-claude.js";
import type { Customer, UnmatchedItem } from "../types.js";

// Every test passes a fake runner. The real CLI is never started.
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const customers = [
  { acntEuId: A, name: "IYZICO ---- IYZI ODEME" }, { acntEuId: B, name: "RBK ---- FLO MAGAZACILIK" },
  { acntEuId: B, name: "FLO ---- FLO MAGAZACILIK" },
] as Customer[];
const items = (count: number, keyword1 = "REEBOK") => Array.from({ length: count }, (_, i) =>
  ({ transactionId: 100 + i, keyword1, keyword2: "", msgContent: "" }) as UnmatchedItem);
type Answer = { n: number; firm: number | null; field?: string; quote?: string; confidence?: string; reason?: string };
const reply = (results: Answer[]) => ({ code: 0, stderr: "", stdout: JSON.stringify({ is_error: false, structured_output: {
  results: results.map(r => ({ field: "kw1", quote: "", confidence: "high", reason: "marka adı", ...r })) } }) });
const asked = (input = "") => input.split("\n").slice(1).map(line => JSON.parse(line) as { n: number; kw1: string });
const answering = (firm: number | null): ClaudeRunner => async (_args, { input }) =>
  reply(asked(input).map(({ n, kw1 }) => ({ n, firm, quote: firm ? kw1 : "" })));

afterEach(() => vi.unstubAllEnvs());

describe("categorizeWithClaude", () => {
  it("runs the CLI without tools and removes its temporary prompt", async () => {
    let promptPath = "";
    const run: ClaudeRunner = async (args, options) => {
      promptPath = args[args.indexOf("--system-prompt-file") + 1];
      expect(await readFile(promptPath, "utf8")).toContain("READ-ONLY");
      expect(args[args.indexOf("--tools") + 1]).toBe("");
      expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]));
      return answering(2)(args, options);
    };
    const result = await categorizeWithClaude({ items: items(1), customers, model: "sonnet" }, {}, run);
    expect(result).toMatchObject({ model: "claude:sonnet", partial: false });
    expect(existsSync(promptPath)).toBe(false);
  });

  it("maps answers to records and keeps unproven brand knowledge below high", async () => {
    const { matches } = await categorizeWithClaude({ items: items(1), customers }, {}, answering(2));
    expect(matches).toEqual([expect.objectContaining({
      transactionId: 100, reviewStatus: "suggested", suggestedAccountEuId: B, matchedValue: "REEBOK", confidence: "medium",
    })]);
  });

  it("lets the model overrule a guessed spelling but not literal evidence", async () => {
    const typo = await categorizeWithClaude({ items: items(1, "IYCIZO"), customers }, {}, answering(null));
    expect(typo.matches[0]).toMatchObject({ reviewStatus: "unmatched", suggestedAccountEuId: null });
    const literal = await categorizeWithClaude({ items: items(1, "IYZICO"), customers }, {}, answering(null));
    expect(literal.matches[0]).toMatchObject({ reviewStatus: "suggested", suggestedAccountEuId: A });
  });

  it("rejects catalog numbers that do not exist", async () => {
    const { matches } = await categorizeWithClaude({ items: items(1), customers }, {}, answering(99));
    expect(matches[0].suggestedAccountEuId).toBeNull();
  });

  it("covers every record once across batches and repairs missing answers", async () => {
    let dropped = false;
    const run: ClaudeRunner = async (args, options) => {
      const texts = asked(options.input);
      if (!dropped && texts.length === 40) {
        dropped = true;
        return reply(texts.slice(1).map(({ n, kw1 }) => ({ n, firm: 2, quote: kw1 })));
      }
      return answering(2)(args, options);
    };
    const done: number[] = [];
    const { matches, batches } = await categorizeWithClaude({ items: items(100), customers }, { onBatchDone: (_i, _n, m) => done.push(m.length) }, run);
    expect(batches).toBe(4);
    expect(matches.map(m => m.transactionId)).toEqual(items(100).map(i => i.transactionId));
    expect(matches.every(m => m.reviewStatus === "suggested")).toBe(true);
    expect(done.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("keeps finished batches when a later one fails", async () => {
    let calls = 0;
    const run: ClaudeRunner = async (args, options) => ++calls === 1 ? answering(2)(args, options) : { code: 1, stdout: "", stderr: "boom" };
    const result = await categorizeWithClaude({ items: items(30), customers }, {}, run);
    expect(result.partial).toBe(true);
    expect(result.failedBatches).toEqual([{ batchIndex: 1, error: expect.stringContaining("boom") }]);
    expect(result.matches.filter(m => m.reviewStatus === "suggested")).toHaveLength(12);
    expect(result.matches.filter(m => m.reviewStatus === "incomplete")).toHaveLength(18);
  });

  it("stops at once when the subscription limit or login fails", async () => {
    const run = vi.fn<ClaudeRunner>(async () => ({ code: 1, stderr: "", stdout: JSON.stringify({ is_error: true, result: "You've hit your limit" }) }));
    await expect(categorizeWithClaude({ items: items(200), customers }, {}, run)).rejects.toThrow("kullanım sınırı");
    expect(run).toHaveBeenCalledTimes(1);
    const signedOut: ClaudeRunner = async () => ({ code: 1, stderr: "", stdout: JSON.stringify({ is_error: true, result: "Please run /login" }) });
    await expect(categorizeWithClaude({ items: items(1), customers }, {}, signedOut)).rejects.toThrow("claude auth login");
  });

  it("propagates a cancelled run", async () => {
    const controller = new AbortController();
    const run: ClaudeRunner = async () => { controller.abort(); throw new DOMException("aborted", "AbortError"); };
    await expect(categorizeWithClaude({ items: items(1), customers }, { signal: controller.signal }, run)).rejects.toThrow("aborted");
  });

  it("rejects models outside the list", async () => {
    await expect(categorizeWithClaude({ items: items(1), customers, model: "--help" }, {}, answering(1))).rejects.toThrow("Unknown Claude model");
  });
});

describe("Claude prompts and environment", () => {
  it("lists each account once, includes rules and hides long numbers", () => {
    const system = buildClaudeSystemPrompt(customers, [{ id: "r", accountName: "IYZICO ---- IYZI ODEME", acntEuId: A, keywords: ["odeme"] }] as never);
    expect(system).toContain("1 | IYZICO | IYZI ODEME");
    expect(system).toContain("2 | RBK, FLO | FLO MAGAZACILIK");
    expect(system).toContain('{"firm":1,"keywords":["odeme"]');
    const user = buildClaudeUserPrompt([{ ...items(1, "ycizo")[0], msgContent: "tc 12345678901" }], customers, []);
    expect(user).toContain("1:IYZICO");
    expect(user).not.toContain("12345678901");
    expect(user).not.toContain("100");
  });

  it("does not hand API keys to the CLI, which would bypass the subscription", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "secret");
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://example.invalid");
    const env = claudeEnvironment();
    expect(Object.keys(env).filter(key => key.startsWith("ANTHROPIC"))).toEqual([]);
    expect(Object.keys(env).some(key => key.toUpperCase() === "PATH")).toBe(true);
  });

  it("reads only login state and plan from the CLI status", async () => {
    const status = await getClaudeStatus(async () => ({ code: 0, stderr: "",
      stdout: JSON.stringify({ loggedIn: true, subscriptionType: "max", email: "someone@example.com" }) }));
    expect(status).toEqual({ installed: true, loggedIn: true, plan: "max" });
  });
});
