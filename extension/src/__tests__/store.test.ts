import { beforeEach, describe, expect, it } from "vitest";
import {
  appendAudit,
  clearAudit,
  checkpointAnalysis,
  clearSession,
  EMPTY_SESSION,
  loadAudit,
  loadSession,
  loadSettings,
  publishFetch,
  updateSession,
  saveSession,
  saveSettings,
} from "../lib/store.js";
import { DEFAULT_SETTINGS } from "../types.js";
import { createChromeStorage, installChromeMock } from "./chrome-mock.js";

describe("extension storage", () => {
  beforeEach(() => {
    installChromeMock().__clear();
  });

  it("loadSettings returns defaults when nothing is stored", async () => {
    const s = await loadSettings();
    expect(s).toEqual(DEFAULT_SETTINGS);
  });

  it("moves settings stored before the Claude switch once, then respects the operator", async () => {
    await chrome.storage.local.set({ "settings.v1": { sessionId: "keep", proxyUrl: "http://localhost:9999", model: "MiniMax-M3", clusteringEnabled: false } });
    const migrated = await loadSettings();
    expect(migrated).toMatchObject({ sessionId: "keep", proxyUrl: "http://localhost:9999", model: "claude:sonnet", clusteringEnabled: true });
    await saveSettings({ ...migrated, model: "MiniMax-M3", clusteringEnabled: false });
    expect(await loadSettings()).toMatchObject({ model: "MiniMax-M3", clusteringEnabled: false });
  });

  it("saveSettings + loadSettings round-trip", async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, sessionId: "abc123", model: "abc-m3" });
    const s = await loadSettings();
    expect(s.sessionId).toBe("abc123");
    expect(s.model).toBe("abc-m3");
  });

  it("loadSession returns EMPTY_SESSION when nothing is stored", async () => {
    const s = await loadSession();
    expect(s).toEqual(EMPTY_SESSION);
  });

  it("saveSession + loadSession round-trip", async () => {
    const session = {
      ...EMPTY_SESSION,
      customers: [{ name: "A", acntEuId: "a-uuid" }],
      items: [{ transactionId: 1 } as never],
      chargedIds: [1, 2, 3],
      firmOverrides: {
        iptal: { accountEuId: "a-uuid", accountName: "A" },
      },
    };
    await saveSession(session);
    const re = await loadSession();
    expect(re.customers[0].acntEuId).toBe("a-uuid");
    expect(re.chargedIds).toEqual([1, 2, 3]);
    expect(re.firmOverrides.iptal.accountEuId).toBe("a-uuid");
  });

  it("rehydrates completed analysis without rewriting the session and discards obsolete checkpoints", async () => {
    const job = { ...EMPTY_SESSION, loadId: "data", analysisId: "job", matches: [
      { transactionId: 1, reviewStatus: "incomplete" as const, matchedField: "keyword1" as const,
        matchedValue: "", suggestedAccountEuId: null, suggestedAccountName: null,
        keywordGroup: "unknown", confidence: "low" as const, reasoning: "" },
    ] };
    await saveSession(job);
    const done = { ...job.matches[0], reviewStatus: "suggested" as const, suggestedAccountEuId: "a" };
    await checkpointAnalysis(job, [done], { model: "local", lastItemsCount: 1 });
    const raw = await chrome.storage.local.get("session.v1");
    expect(raw["session.v1"].matches).toEqual(job.matches);
    expect((await loadSession()).matches).toEqual([done]);
    const final = await updateSession(job, { matches: job.matches });
    expect((await loadSession()).matches).toEqual(final.matches);
    await expect(checkpointAnalysis(job, [done], { model: "local" })).rejects.toThrow();
    await updateSession(final, { analysisId: "next" });
    await expect(checkpointAnalysis(job, [done], { model: "local" })).rejects.toThrow();
    await clearSession();
    expect(await loadSession()).toEqual(EMPTY_SESSION);
  });

  it("preserves same-source edits and refuses stale analysis writes", async () => {
    const firm = { accountEuId: "firm", accountName: "Firm" };
    const first = { ...EMPTY_SESSION, loadId: "old", source: "live" as const,
      items: [{ transactionId: 1, id: "1" } as never], txFirmOverrides: { 1: firm } };
    await saveSession(first);
    const second = await publishFetch({ ...first, loadId: "new", txFirmOverrides: {} });
    expect(second.txFirmOverrides[1]).toEqual(firm);
    await expect(updateSession(first, { matches: [] })).rejects.toThrow();
    const demo = await publishFetch({ ...second, source: "demo", loadId: "demo", txFirmOverrides: {} });
    expect(demo.txFirmOverrides).toEqual({});
  });

  it("clearSession clears only the session key, not settings or audit", async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, sessionId: "x" });
    await saveSession({ ...EMPTY_SESSION, chargedIds: [9] });
    await appendAudit({
      transactionId: 9,
      accountEuId: "a",
      accountName: "A",
      transactionIds: [9],
      status: "success",
      resultCode: 0,
      resultDetails: "ok",
      sentAt: new Date().toISOString(),
    });
    await clearSession();
    expect((await loadSession()).chargedIds).toEqual([]);
    expect((await loadSettings()).sessionId).toBe("x");
    expect((await loadAudit()).length).toBe(1);
  });

  it("appendAudit appends and trims to 5000 entries", async () => {
    for (let i = 0; i < 5005; i++) {
      await appendAudit({
        transactionId: i,
        accountEuId: "a",
        accountName: null,
        transactionIds: [i],
        status: "success",
        resultCode: 0,
        resultDetails: "",
        sentAt: new Date().toISOString(),
      });
    }
    const log = await loadAudit();
    expect(log.length).toBe(5000);
    expect(log[0].transactionId).toBe(5);
    expect(log[log.length - 1].transactionId).toBe(5004);
  });

  it("clearAudit wipes the log", async () => {
    await appendAudit({
      transactionId: 1,
      accountEuId: "a",
      accountName: null,
      transactionIds: [1],
      status: "success",
      resultCode: 0,
      resultDetails: "",
      sentAt: new Date().toISOString(),
    });
    await clearAudit();
    expect(await loadAudit()).toEqual([]);
  });
});

describe("storage internals", () => {
  it("createChromeStorage get/set/remove behaviour", async () => {
    const s = createChromeStorage();
    await s.set({ foo: 1, bar: "x" });
    expect(await s.get(["foo"])).toEqual({ foo: 1 });
    expect(await s.get(["foo", "bar"])).toEqual({ foo: 1, bar: "x" });
    expect(await s.get(["missing"])).toEqual({});
    await s.remove("foo");
    expect(await s.get(["foo", "bar"])).toEqual({ bar: "x" });
  });
});
