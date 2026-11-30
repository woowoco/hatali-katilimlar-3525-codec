/** Isolated Chromium benchmark. Requires a Chromium executable and a built extension.
 * node tests/measure-review.mjs <chromium.exe> [extension/dist]
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [binary, dist = "extension/dist"] = process.argv.slice(2);
if (!binary || !WebSocket) throw new Error("Supply a Chromium executable and use Node 22+.");
const profile = await mkdtemp(join(tmpdir(), "3525-review-"));
const extension = resolve(dist);
const browser = spawn(binary, [
  "--headless=new", "--disable-background-networking", "--disable-sync", "--no-first-run",
  "--proxy-server=http://127.0.0.1:1", "--remote-debugging-port=0", "--user-data-dir=" + profile,
  "--disable-extensions-except=" + extension, "--load-extension=" + extension, "about:blank",
], { stdio: "ignore", windowsHide: true });

async function until(read, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    try {
      const result = await read();
      if (result) return result;
    } catch (error) {
      if (!(error instanceof TypeError) && error.code !== "ENOENT") throw error;
    }
    await wait(75);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for Chromium.");
}

function rpc(url) {
  const socket = new WebSocket(url);
  const open = new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", fail, { once: true });
  });
  let next = 0;
  return {
    close: () => socket.close(),
    async send(method, params = {}) {
      await open;
      const id = ++next;
      return new Promise((done, fail) => {
        const timer = setTimeout(() => {
          socket.removeEventListener("message", receive);
          fail(new Error("CDP command timed out: " + method));
        }, 20000);
        function receive(event) {
          const message = JSON.parse(event.data);
          if (message.id !== id) return;
          clearTimeout(timer);
          socket.removeEventListener("message", receive);
          if (message.error) fail(new Error(message.error.message));
          else done(message.result);
        }
        socket.addEventListener("message", receive);
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    async eval(expression) {
      const outcome = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (outcome.exceptionDetails) throw new Error(outcome.exceptionDetails.exception?.description ?? "Script failed");
      return outcome.result.value;
    },
  };
}

try {
  const port = await until(async () => (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]);
  const base = "http://127.0.0.1:" + port;
  const worker = await until(async () => (await (await fetch(base + "/json/list")).json()).find(
    target => target.type === "service_worker" && target.url.endsWith("/service-worker-loader.js"),
  ));
  const origin = worker.url.slice(0, worker.url.lastIndexOf("/"));
  const page = await (await fetch(base + "/json/new?" + origin + "/index.html", { method: "PUT" })).json();
  const client = rpc(page.webSocketDebuggerUrl);
  try {
    await until(() => client.eval('typeof chrome.storage?.local?.set === "function"'));
    await client.eval(`(async () => {
      const customers = Array.from({length:180}, (_,i) => ({
        acntEuId:"11111111-1111-1111-1111-"+String(i+1).padStart(12,"0"), name:"Firma "+String(i+1).padStart(3,"0"),
      }));
      const items = Array.from({length:5929}, (_,i) => ({transactionId:i+1,id:String(i+1),keyword1:"AKTIF",
        keyword2:"",msgContent:i===5928?"nadir arama örneği":"örnek içerik",phone:"",
        shortCode:"3525",msgDate:"2026-11-30"}));
      const matches = items.map((row,i) => ({transactionId:row.transactionId,matchedField:"keyword1",
        matchedValue:"AKTIF",keywordGroup:i===5928?"needle-match":"ortak",confidence:"high",
        suggestedAccountEuId:customers[i%180].acntEuId,suggestedAccountName:customers[i%180].name,
        reviewStatus:"suggested",reasoning:"fixture"}));
      await chrome.storage.local.set({
        "settings.v1":{sessionId:"mock",demoMode:true,proxyUrl:"http://127.0.0.1:1"},
        "session.v1":{source:"demo",loadId:"bench",analysisId:"test",customers,items,matches},
      });
      return true;
    })()`);
    await client.send("Page.navigate", { url: origin + "/index.html#/review" });
    const samples = [];
    for (let i = 0; i < 5; i++) {
      await client.send("Page.reload", { ignoreCache: true });
      await until(() => client.eval('document.querySelector(".review-firm-section tbody tr") !== null'));
      samples.push(await client.eval(`(async () => {
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        await frame(); await frame();
        const open = performance.now();
        const rows = document.querySelectorAll(".review-firm-section tbody tr").length;
        const selected = performance.now();
        document.querySelector('.review-firm-section button[aria-label="Seç"]').click();
        await frame(); await frame();
        if (!document.querySelector(".review-firm-section tr.selected")) throw Error("selection not rendered");
        const select = performance.now() - selected;
        const query = document.querySelector(".toolbar-search input");
        const started = performance.now();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(query,"needle-match");
        query.dispatchEvent(new Event("input",{bubbles:true}));
        while (!document.querySelector(".review-firm-section tbody")?.textContent.includes("#5929")) {
          if (performance.now() - started > 4500) throw Error("search result not rendered");
          await frame();
        }
        await frame();
        return {open:Math.round(open),select:Math.round(select),search:Math.round(performance.now()-started),rows};
      })()`));
    }
    assert.equal(samples.length, 5);
    console.log(JSON.stringify(samples));
  } finally {
    client.close();
  }
} finally {
  if (browser.exitCode === null) {
    browser.kill();
    await Promise.race([once(browser, "exit"), wait(4000)]);
  }
  // The temporary profile is unique to this invocation.
  if (dirname(resolve(profile)) === resolve(tmpdir())) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
