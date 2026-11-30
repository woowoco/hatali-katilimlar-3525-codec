// @vitest-environment jsdom
import { act, createElement as h, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type ItemMatch } from "../types.js";
import { EMPTY_SESSION, loadAudit, loadSession, pendingCharges, saveSettings, saveSession } from "../lib/store.js";
import { StepReview } from "../popup/components/StepReview.js";
import { ToastProvider } from "../popup/components/Toast.js";
import { installChromeMock } from "./chrome-mock.js";
import { charged } from "../lib/api.js";

vi.mock("../lib/api.js", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/api.js")>(), charged: vi.fn(),
}));
const a = "11111111-1111-1111-1111-111111111111";
const b = "22222222-2222-2222-2222-222222222222";
const settings = { ...DEFAULT_SETTINGS, sessionId: "mock", demoMode: false };
const matches: ItemMatch[] = [a, b, a].map((id, i) => ({
  transactionId: i + 1, matchedField: "keyword2", matchedValue: id === a ? "A" : "B",
  suggestedAccountEuId: id, suggestedAccountName: id === a ? "A" : "B",
  keywordGroup: "shared", reasoning: "", confidence: "high", reviewStatus: "suggested",
}));
const initial = {
  ...EMPTY_SESSION, source: "live" as const, loadId: "fixture", analysisId: "run",
  customers: [{ name: "A", acntEuId: a }, { name: "B", acntEuId: b }], matches,
  items: matches.map(m => ({ transactionId: m.transactionId, keyword1: "", keyword2: m.matchedValue,
    msgContent: "", shortCode: "3525", phone: "", msgDate: "", id: String(m.transactionId) })),
};
let mount: HTMLDivElement;
let root: Root;
async function renderReview() {
  const stored = await loadSession();
  function Context() {
    const [session, setSession] = useState(stored);
    return h(Outlet, { context: { settings, session, setSession } });
  }
  await act(async () => root.render(h(MemoryRouter, {}, h(ToastProvider, {
    children: h(Routes, {}, h(Route, { element: h(Context) }, h(Route, { index: true, element: h(StepReview) }))),
  }))));
}
async function selectSecond() {
  const row = Array.from(mount.querySelectorAll("tbody tr")).find(r => r.textContent?.includes("#2"))!;
  const section = row.closest("section")!;
  await act(async () => row.querySelector<HTMLButtonElement>('button[aria-label="Seç"]')!.click());
  return Array.from(section.querySelectorAll("button")).find(btn => btn.textContent?.includes("Ücretlendir"))!;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(f, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const locks = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: (name: string, ...args: unknown[]) => {
      const callback = args[args.length - 1] as (lock: object | null) => unknown;
      const existing = locks.get(name);
      if (existing && (args[0] as { ifAvailable?: boolean }).ifAvailable) return Promise.resolve(callback(null));
      const result = (existing ?? Promise.resolve()).then(() => callback({}));
      const tail = result.then(() => undefined, () => undefined);
      locks.set(name, tail);
      void tail.then(() => { if (locks.get(name) === tail) locks.delete(name); });
      return result;
    },
  } });
  installChromeMock();
  await saveSettings(settings);
  await saveSession(initial);
  vi.mocked(charged).mockReset().mockResolvedValue({
    isSuccess: true, resultCode: 0, resultDetails: "OK", resultObject: true, exceptionInformation: null,
  });
  mount = document.createElement("div");
  root = createRoot(mount);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("manual Review button", () => {
  it("keeps A/B/A by transaction and sends only the clicked section's selected ID", async () => {
    await renderReview();
    const button = await selectSecond();
    expect(charged).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(charged).toHaveBeenCalledTimes(1);
    expect(charged).toHaveBeenCalledWith("mock", b, [2], false);
    expect((await loadSession()).chargedIds).toEqual([2]);
  });

  it.each(["audit.v1", "session.v1"])("keeps a durable block after server success and failed %s write", async key => {
    await renderReview();
    const button = await selectSecond();
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    vi.spyOn(chrome.storage.local, "set").mockImplementation(async data => {
      if (key in data) throw new Error("storage failure");
      await set(data);
    });
    await act(async () => button.click());
    expect(charged).toHaveBeenCalledTimes(1);
    expect(await pendingCharges(false)).toMatchObject([{ ids: [2], confirmed: true }]);
    await act(async () => root.unmount());
    root = createRoot(mount);
    await renderReview();
    expect(mount.textContent).toContain("Sunucu onayladı");
    expect(mount.querySelector("tbody")?.textContent).not.toContain("#2");
    expect(charged).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("queues a second click, saves both outcomes and keeps the open list (first success: %s)", async ok => {
    let finish!: (value: Awaited<ReturnType<typeof charged>>) => void;
    vi.mocked(charged).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await renderReview();
    const button = await selectSecond();
    await act(async () => button.click());
    expect(charged).toHaveBeenCalledTimes(1);

    const otherFirm = mount.querySelector<HTMLElement>('section[data-firm-key="' + a + '"]')!;
    const rules = [...otherFirm.querySelectorAll("button")].find(b => b.textContent?.trim() === "Firma kuralları")!;
    await act(async () => rules.click());
    await act(async () => otherFirm.querySelector<HTMLButtonElement>('button[aria-label="Seç"]')!.click());
    const otherCharge = [...otherFirm.querySelectorAll("button")].find(b => b.textContent?.includes("Ücretlendir"))!;
    expect(otherCharge.disabled).toBe(false);
    await act(async () => otherCharge.click());
    expect(charged).toHaveBeenCalledTimes(1);
    expect(await pendingCharges(false)).toMatchObject([
      { accountEuId: b, ids: [2], phase: "sending" },
      { accountEuId: a, ids: [1], phase: "queued" },
    ]);

    await act(async () => finish({
      isSuccess: ok, resultCode: ok ? 0 : 1, resultDetails: ok ? "OK" : "Reddedildi",
      resultObject: ok, exceptionInformation: null,
    }));
    expect(charged).toHaveBeenCalledTimes(2);
    expect(charged).toHaveBeenNthCalledWith(2, "mock", a, [1], false);
    expect((await loadSession()).chargedIds).toEqual(ok ? [2, 1] : [1]);
    expect((await loadAudit()).map(record => record.status)).toEqual([ok ? "success" : "error", "success"]);
    expect(await pendingCharges(false)).toEqual([]);
    expect(mount.contains(otherFirm)).toBe(true);
    expect(rules.getAttribute("aria-expanded")).toBe("true");
    expect(otherFirm.textContent).toContain("#3");
  });

  it("lets the operator find an exact transaction and reassign it without a POST", async () => {
    await renderReview();
    const input = mount.querySelector<HTMLInputElement>(".toolbar-search input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#2");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const rows = Array.from(mount.querySelectorAll("tbody tr"));
    expect(rows.map(row => row.querySelector(".tx-id")?.textContent?.trim())).toEqual(["#2"]);
    await act(async () => rows[0].querySelector<HTMLButtonElement>(".tx-firm-picker button")!.click());
    await act(async () => {
      const select = mount.querySelector<HTMLSelectElement>(".tx-firm-picker select")!;
      select.value = a;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect((await loadSession()).txFirmOverrides[2].accountEuId).toBe(a);
    expect(charged).not.toHaveBeenCalled();
  });

  it("keeps an unknown outcome out of the selection after a lost response", async () => {
    vi.mocked(charged).mockRejectedValue(new Error("lost response"));
    await renderReview();
    const button = await selectSecond();
    await act(async () => button.click());
    expect(charged).toHaveBeenCalledTimes(1);
    expect(await pendingCharges(false)).toMatchObject([{ ids: [2], confirmed: false }]);
    expect(mount.textContent).toContain("uzlaştırma bekliyor");
  });

  it("blocks demo data and legacy sessions in live mode", async () => {
    for (const source of ["demo", undefined] as const) {
      await saveSession({ ...initial, source });
      await renderReview();
      const button = await selectSecond();
      expect(button.disabled).toBe(true);
      await act(async () => button.click());
      await act(async () => root.unmount());
      root = createRoot(mount);
    }
    expect(charged).not.toHaveBeenCalled();
  });
});
