import { allCatalogEntries, findCatalogEntry, type CatalogEntry } from "./chain-catalog";

/**
 * REST failover over the endpoints a catalog entry lists.
 *
 * Callers keep building URLs from the entry's primary `rest`; `failoverFetch`
 * recognises which chain that base belongs to and, on a timeout, a network
 * error or an HTTP 5xx, repeats the same path on the next listed endpoint. The
 * endpoint that answered is remembered for the session, so a dead primary
 * costs one timeout per chain, not one per request. Only hosts that come from
 * the catalog (built in or added by the user) are ever contacted.
 */

const DEFAULT_ATTEMPT_TIMEOUT_MS = 8_000;

/** Chain id to the base that last answered. Lives as long as the worker or popup. */
const working = new Map<string, string>();

function strip(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Every REST base of an entry, primary first. */
export function restBasesOf(entry: CatalogEntry | undefined): string[] {
  if (!entry) return [];
  const out: string[] = [];
  for (const url of [entry.rest, ...(entry.restFallbacks ?? [])]) {
    if (!url) continue;
    const base = strip(url);
    if (base && !out.includes(base)) out.push(base);
  }
  return out;
}

/** A network the registry says is shut down. Not read automatically. */
export function isRetiredChain(chainId: string): boolean {
  return findCatalogEntry(chainId)?.status === "killed";
}

/** The remembered endpoint first, then the catalog order. */
export function orderedRestBases(entry: CatalogEntry): string[] {
  const bases = restBasesOf(entry);
  const remembered = working.get(entry.chainId);
  if (remembered && bases.includes(remembered)) {
    return [remembered, ...bases.filter((b) => b !== remembered)];
  }
  return bases;
}

export function rememberWorkingRest(chainId: string, base: string): void {
  working.set(chainId, strip(base));
}

export function forgetWorkingEndpoints(): void {
  working.clear();
}

/** The entry and base that `url` points under, if it is a catalog endpoint. */
function locate(url: string): { entry: CatalogEntry; base: string; path: string } | null {
  for (const entry of allCatalogEntries()) {
    for (const base of restBasesOf(entry)) {
      if (url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`)) {
        return { entry, base, path: url.slice(base.length) };
      }
    }
  }
  return null;
}

async function attempt(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const outer = init.signal;
  const relay = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", relay, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", relay);
  }
}

/**
 * `fetch` with failover for read requests. `timeoutMs` bounds each attempt.
 * Returns the last response when every endpoint answered 5xx, and throws the
 * last error when none answered at all. Never use for a request that must not
 * be sent twice (broadcasting).
 */
export async function failoverFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_ATTEMPT_TIMEOUT_MS,
): Promise<Response> {
  const found = locate(url);
  if (!found) return attempt(url, init, timeoutMs);
  const bases = orderedRestBases(found.entry);
  let lastResponse: Response | null = null;
  let lastError: unknown = null;
  for (const base of bases) {
    if (init.signal?.aborted) break;
    try {
      const res = await attempt(`${base}${found.path}`, init, timeoutMs);
      if (res.status >= 500) {
        lastResponse = res;
        continue;
      }
      rememberWorkingRest(found.entry.chainId, base);
      return res;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastResponse) return lastResponse;
  throw lastError ?? new Error("No endpoint answered");
}
