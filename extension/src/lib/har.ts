// Extract the operator's `sessionid` from a Chrome DevTools HAR capture.
//
// Why: the admin-panel SPA keeps its session id in JavaScript memory, not
// in any cookie or localStorage / sessionStorage entry. The only durable
// copy we can read from outside the page is the `sessionid` request
// header that the SPA stamps on every backend call. That header is
// preserved verbatim in HAR exports (`request.headers[]`).
//
// Spec: http://www.softwareishard.com/blog/har-12-spec/

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HarSessionResult =
  | { status: "found"; sessionId: string }
  | { status: "invalid-har" | "empty-har" | "missing-header" | "invalid-header" };

export function inspectHarSession(text: string): HarSessionResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { status: "invalid-har" };
  }
  const entries = (parsed as { log?: { entries?: unknown[] } })?.log?.entries;
  if (!Array.isArray(entries)) return { status: "invalid-har" };
  if (entries.length === 0) return { status: "empty-har" };
  let foundHeader = false;

  for (const entry of entries) {
    const headers =
      (entry as { request?: { headers?: { name: string; value: string }[] } })
        ?.request?.headers;
    if (!Array.isArray(headers)) continue;
    for (const header of headers) {
      if (typeof header?.name !== "string" || header.name.trim().toLowerCase() !== "sessionid") continue;
      foundHeader = true;
      if (typeof header.value !== "string") continue;
      const sessionId = header.value.trim();
      if (UUID_RE.test(sessionId)) return { status: "found", sessionId };
    }
  }
  return { status: foundHeader ? "invalid-header" : "missing-header" };
}

/** Return the first valid sessionid in a captured request header. */
export function extractSessionFromHar(text: string): string | undefined {
  const result = inspectHarSession(text);
  return result.status === "found" ? result.sessionId : undefined;
}
