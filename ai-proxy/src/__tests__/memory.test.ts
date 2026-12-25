import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildClaudeSystemPrompt } from "../categorize-claude.js";
import { messageKey } from "../matcher.js";
import { FirmMemory, MemoryInputError, type LearnInput } from "../memory.js";
import { memoryRoutes } from "../memory-routes.js";
import { CODEC_ACCOUNT_EU_ID, type UnmatchedItem } from "../types.js";

const IYZICO = "11111111-1111-1111-1111-111111111111";
const FLO = "22222222-2222-2222-2222-222222222222";
const customers = [
  { name: "IYZICO ---- IYZI ODEME (IYZ%)", acntEuId: IYZICO },
  { name: "FLO ---- FLO MAGAZACILIK (FLO%)", acntEuId: FLO },
];
const item = (keyword1: string, keyword2 = "", msgContent = "", transactionId = 1) =>
  ({ transactionId, keyword1, keyword2, msgContent }) as UnmatchedItem;
const decision = (text: string, accountEuId = IYZICO, source: LearnInput["source"] = "corrected"): LearnInput =>
  ({ item: item(text), accountEuId, accountName: accountEuId === FLO ? "FLO" : "IYZICO", source });

let memory: FirmMemory;
beforeEach(() => { memory = new FirmMemory(":memory:"); });
afterEach(() => memory.close());

describe("messageKey", () => {
  it.each([["ycizo", "RET"], ["RET", "ycizo"], ["YCİZO", ""], ["ycizo iptal", ""], ["RET:ycizo", ""]])(
    "gives %s / %s one key", (a, b) => expect(messageKey([a, b])?.key).toBe("ycizo"));
  it.each(["", "RET", "İPTAL", "3525", "12 34", "SMS RET", "bu mesajları artık almak hiç istemiyorum beni rahat bırakın"])(
    "has no key for %j", text => expect(messageKey([text])).toBeUndefined());
});

describe("FirmMemory", () => {
  it("recalls a corrected text in any spelling of the command", () => {
    memory.learn([decision("ycizo")]);
    const matches = memory.recall([item("RET", "YCIZO", "", 5), item("iyzico", "", "", 6)], customers);
    expect([...matches.keys()]).toEqual([5]);
    expect(matches.get(5)).toMatchObject({
      suggestedAccountEuId: IYZICO, matchedField: "keyword2", suggestionSource: "memory", reviewStatus: "suggested",
    });
  });

  it("moves a key to the newest firm instead of keeping both", () => {
    memory.learn([decision("ycizo", FLO)]);
    const result = memory.learn([decision("ycizo", IYZICO)]);
    expect(result.changes[0].previous?.accountEuId).toBe(FLO);
    expect(memory.list()).toMatchObject([{ key: "ycizo", accountEuId: IYZICO }]);
  });

  it("does not let an approval undo a deliberate correction", () => {
    memory.learn([decision("ycizo", IYZICO, "corrected")]);
    const result = memory.learn([decision("ycizo", FLO, "approved")]);
    expect(result).toMatchObject({ changes: [], kept: [{ accountEuId: IYZICO }] });
  });

  it("counts repeats and skips texts that do not name a firm", () => {
    const result = memory.learn([decision("ycizo"), decision("ycizo ret"), decision("RET")]);
    expect(result).toMatchObject({ confirmed: 1, skipped: 1 });
    expect(memory.list()[0].uses).toBe(2);
  });

  it("never stores phone-like numbers", () => {
    memory.learn([decision("ycizo 05551234567")]);
    expect(memory.list()[0].text).toBe("YCIZO");
    expect(memory.list()[0].key).toBe("ycizo");
    memory.learn([{ ...decision(""), item: item("0555 flo", "123", "45 67") }, { ...decision(""), item: item("a0555", "b123", "c45 67") }]);
    expect(memory.list().map(entry => entry.key)).toEqual(["flo", "ycizo"]);
  });

  it("stores nothing when one decision in the list is invalid", () => {
    expect(() => memory.learn([decision("ycizo"), { ...decision("flo"), accountEuId: "null" }])).toThrow(MemoryInputError);
    expect(memory.list()).toEqual([]);
  });

  it("does not suggest a firm that left the catalog", () => {
    memory.learn([decision("ycizo")]);
    expect(memory.recall([item("ycizo")], [customers[1]]).size).toBe(0);
  });

  it("returns a text assigned to Codec without an account id", () => {
    memory.learn([decision("abcde", CODEC_ACCOUNT_EU_ID)]);
    expect(memory.recall([item("abcde")], customers).get(1)).toMatchObject({
      suggestedAccountEuId: null, reviewStatus: "unmatched", suggestionSource: "memory",
    });
  });

  it("adds, renames, moves and removes keys by hand", () => {
    const entry = memory.add("ycizo", FLO, "FLO");
    expect(() => memory.add("RET ycizo", IYZICO, "IYZICO")).toThrow(/FLO/);
    expect(() => memory.add("RET", IYZICO, "IYZICO")).toThrow(MemoryInputError);
    expect(memory.update(entry.id, { text: "yzico" })?.key).toBe("yzico");
    expect(memory.update(entry.id, { accountEuId: IYZICO, accountName: "IYZICO" })?.accountEuId).toBe(IYZICO);
    expect(memory.update(999, { text: "x1" })).toBeUndefined();
    expect(memory.remove([entry.id, 999])).toBe(1);
    expect(memory.recall([item("yzico")], customers).size).toBe(0);
  });

  it("keeps the list after a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "firm-memory-"));
    try {
      const first = new FirmMemory(join(dir, "sub", "test.db"));
      first.add("ycizo", IYZICO, "IYZICO");
      first.close();
      const second = new FirmMemory(join(dir, "sub", "test.db"));
      expect(second.list()).toHaveLength(1);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows confirmed texts to Claude and keeps the prompt read-only", () => {
    memory.add("ycizo", IYZICO, "IYZICO");
    const prompt = buildClaudeSystemPrompt(customers, [], memory.examples());
    expect(prompt).toContain("READ-ONLY");
    expect(prompt).toMatch(/CONFIRMED BY THE OPERATOR ===\n\{"text":"YCIZO","firm":\d+\}/);
    expect(buildClaudeSystemPrompt(customers, [])).not.toContain("CONFIRMED");
  });
});

describe("memory API", () => {
  it("serves the list and answers with clear errors", async () => {
    const app = express().use(express.json()).use("/memory", memoryRoutes(() => memory));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/memory${path}`, {
        method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: await res.json() as any };
    };
    try {
      const { body: entry } = await call("POST", "", { text: "ycizo", accountEuId: FLO, accountName: "FLO" });
      expect((await call("POST", "", { text: "ycizo", accountEuId: FLO, accountName: "FLO" })).status).toBe(400);
      expect((await call("PUT", `/${entry.id}`, { accountEuId: IYZICO, accountName: "IYZICO" })).body.accountEuId).toBe(IYZICO);
      expect((await call("PUT", "/999", { text: "abc" })).status).toBe(404);
      expect((await call("POST", "/learn", { decisions: [{ source: "robot" }] })).status).toBe(400);
      expect((await call("POST", "/learn", { decisions: [decision("floo", FLO)] })).body.changes).toHaveLength(1);
      expect((await call("POST", "/remove", { ids: [entry.id] })).body).toEqual({ removed: 1 });
      expect((await call("GET", "")).body.entries).toHaveLength(1);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
