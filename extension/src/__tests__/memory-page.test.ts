// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SESSION } from "../lib/store.js";
import type { MemoryEntry } from "../lib/memory.js";
import { StepMemory } from "../popup/components/StepMemory.js";
import { ToastProvider } from "../popup/components/Toast.js";
import { DEFAULT_SETTINGS } from "../types.js";
import { installChromeMock } from "./chrome-mock.js";

const a = "11111111-1111-1111-1111-111111111111";
const b = "22222222-2222-2222-2222-222222222222";
let entries: MemoryEntry[];
let nextId: number;
let mount: HTMLDivElement;
let root: Root;

/** Minimal in-memory copy of the proxy endpoints. */
async function proxy(url: string, init: RequestInit = {}) {
  const path = new URL(url).pathname.replace("/memory", "");
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (path === "/remove") {
    entries = entries.filter(entry => !body.ids.includes(entry.id));
    return Response.json({ removed: body.ids.length });
  }
  if (init.method === "PUT") {
    entries = entries.map(entry => entry.id === Number(path.slice(1)) ? { ...entry, ...body } : entry);
    return Response.json(entries.find(entry => entry.id === Number(path.slice(1))));
  }
  if (init.method === "POST") {
    if (entries.some(entry => entry.text === body.text)) return Response.json({ error: `"${body.text}" zaten kayıtlı.` }, { status: 400 });
    entries = [...entries, make(nextId++, body.text, body.accountEuId, body.accountName)];
    return Response.json(entries.at(-1));
  }
  return Response.json({ entries });
}
const make = (id: number, text: string, accountEuId: string, accountName: string): MemoryEntry => ({
  id, key: text.toLowerCase(), text, accountEuId, accountName, source: "manual", uses: 1, createdAt: "2026-12-01", updatedAt: "2026-12-01",
});
const button = (label: string) => [...mount.querySelectorAll("button")].find(btn => btn.textContent?.trim() === label)!;
const click = (element: HTMLElement) => act(async () => element.click());
const firmOf = (text: string) => entries.find(entry => entry.text === text)?.accountEuId;
async function type(label: string, value: string) {
  const input = mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function render(demoMode = false) {
  const context = { settings: { ...DEFAULT_SETTINGS, demoMode },
    session: { ...EMPTY_SESSION, customers: [{ name: "A ---- Firma A", acntEuId: a }, { name: "B ---- Firma B", acntEuId: b }] } };
  await act(async () => root.render(h(MemoryRouter, {}, h(ToastProvider, {
    children: h(Routes, {}, h(Route, { element: h(Outlet, { context }) }, h(Route, { index: true, element: h(StepMemory) }))),
  }))));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(f, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.stubGlobal("fetch", vi.fn(proxy));
  installChromeMock();
  entries = [make(1, "YCIZO", b, "B ---- Firma B"), make(2, "FLOO", a, "A ---- Firma A")];
  nextId = 3;
  mount = document.createElement("div");
  // Forms submit only inside the document.
  document.body.append(mount);
  root = createRoot(mount);
});
afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
});

describe("Firma Hafızası page", () => {
  it("moves a wrongly assigned key to another firm and back", async () => {
    await render();
    await click(button("YCIZO"));
    await click(button("Başka firmaya taşı"));
    await click(mount.querySelector<HTMLElement>(`dialog [data-firm="${a}"]`)!);
    expect(firmOf("YCIZO")).toBe(a);
    await click(button("Geri al"));
    expect(firmOf("YCIZO")).toBe(b);
  });

  it("deletes a key and can restore it", async () => {
    await render();
    await click(button("YCIZO"));
    await click(button("Sil"));
    expect(firmOf("YCIZO")).toBeUndefined();
    await click(button("Geri al"));
    expect(firmOf("YCIZO")).toBe(b);
  });

  it("renames a key", async () => {
    await render();
    await click(button("YCIZO"));
    await type("Anahtar metni", "YZICO");
    await click(button("Kaydet"));
    expect(entries.map(entry => entry.text)).toEqual(["YZICO", "FLOO"]);
  });

  it("adds several keys, and keeps a refused one in the box with the reason", async () => {
    await render();
    await click(button("Firma seç"));
    await click(mount.querySelector<HTMLElement>(`dialog [data-firm="${a}"]`)!);
    await type("Yeni anahtar", "yeni1, FLOO");
    await click(button("Ekle"));
    expect(firmOf("yeni1")).toBe(a);
    expect(mount.querySelector<HTMLInputElement>('input[aria-label="Yeni anahtar"]')!.value).toBe("FLOO");
    expect(mount.textContent).toContain('"FLOO" zaten kayıtlı.');
  });

  it("filters by firm or key", async () => {
    await render();
    await type("Hafızada ara", "firma b");
    expect([...mount.querySelectorAll("section")].map(section => section.dataset.firmKey)).toEqual([b]);
  });

  it("is read-only in demo mode and explains a closed proxy", async () => {
    await render(true);
    expect(button("YCIZO").disabled).toBe(true);
    expect(button("Ekle")).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(mount);
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await render();
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain("AI proxy açık mı?");
  });
});
