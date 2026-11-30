/**
 * Offline audit. Run with:
 * node --import tsx tests/measure-motor.ts <capture.har> [labels.json] [reference-matches.json]
 * labels.json is an object keyed by txId with UUID or null values.
 * Reference matches is a JSON ItemMatch array from an earlier run.
 * Only aggregate counts and timings are written to stdout.
 */
import { readFileSync } from "node:fs";
import { buildUserPrompt, chunkItems, classifyLocally, planBatches, scopeCandidates } from "../ai-proxy/src/prompts.js";
import type { Customer, ItemMatch, UnmatchedItem } from "../ai-proxy/src/types.js";
import { clusterByFingerprint, expandClusterMatches } from "../extension/src/lib/clustering.js";

const [capturePath, labelsPath, referencePath] = process.argv.slice(2);
if (!capturePath) throw new Error("Provide the path to a local HAR capture.");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
type CaptureEntry = {
  request: { url: string };
  response: { status: number; content: { text?: string; encoding?: string } };
};
const entries = readJson(capturePath).log.entries as CaptureEntry[];
function capturedList<T>(endpoint: string): T[] {
  for (const { request, response } of [...entries].reverse()) {
    if (response.status !== 200 || !new URL(request.url).pathname.endsWith("/" + endpoint)) continue;
    const { text, encoding } = response.content;
    if (!text) continue;
    const payload = JSON.parse(encoding === "base64" ? Buffer.from(text, "base64").toString("utf8") : text);
    if (Array.isArray(payload.resultObject)) return payload.resultObject;
  }
  throw new Error("No successful captured list for " + endpoint);
}

const customers = capturedList<Customer>("GetCustomersToBeCharged");
const items = capturedList<UnmatchedItem>("GetUnMatchedList");
const started = performance.now();
const { representatives, clusterMap } = clusterByFingerprint(items);
const matches = expandClusterMatches(classifyLocally(representatives, customers, []), clusterMap);
const milliseconds = Math.round(performance.now() - started);
const original = chunkItems(representatives);
const planned = planBatches(representatives, customers, []);
const bytes = (prompt: string) => Buffer.byteLength(prompt);
const labels: Record<string, string | null> = labelsPath ? readJson(labelsPath) : {};
const candidates = scopeCandidates(items, customers, []);
const labeled = matches.filter(match => Object.hasOwn(labels, match.transactionId));
const proposed = labeled.filter(match => match.reviewStatus === "suggested");
const misses = items.filter(item => {
  const label = labels[item.transactionId];
  return label && candidates.has(item.transactionId) && !candidates.get(item.transactionId)!.has(label);
});
const reference = new Map<number, ItemMatch>(referencePath
  ? (readJson(referencePath) as ItemMatch[]).filter(Boolean).map(match => [match.transactionId, match])
  : []);
const comparable = matches.filter(match => reference.has(match.transactionId));
const wrong = proposed.filter(match => labels[match.transactionId] !== match.suggestedAccountEuId).length;

console.log(JSON.stringify({
  records: items.length, catalog: customers.length, representatives: representatives.length,
  milliseconds,
  sessionDataBytes: bytes(JSON.stringify({ customers, items, matches })),
  exampleCheckpointBytes: bytes(JSON.stringify({ completed: matches.slice(0, 500) })),
  beforeBatches: original.length, afterBatches: planned.length,
  beforeBytes: original.reduce((sum, batch) => sum + bytes(buildUserPrompt(customers, batch)), 0),
  afterBytes: planned.reduce((sum, batch) => sum + bytes(buildUserPrompt(customers, batch, [], scopeCandidates(batch, customers, []))), 0),
  statusCounts: Object.fromEntries(["suggested", "conflict", "incomplete", "unmatched"].map(
    status => [status, matches.filter(match => match.reviewStatus === status).length],
  )),
  labeled: labeled.length, labeledProposals: proposed.length, wrong, right: proposed.length - wrong,
  narrowedLabeledWithFirm: items.filter(item => labels[item.transactionId] && candidates.has(item.transactionId)).length,
  narrowedWithGoldOutsideScope: misses.length,
  baselineComparable: comparable.length,
  baselineFirmDifferences: comparable.filter(m => m.suggestedAccountEuId !== reference.get(m.transactionId)!.suggestedAccountEuId).length,
}, null, 2));
