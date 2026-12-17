import {
  allCatalogEntries,
  findCatalogEntry,
  getCustomCatalogEntries,
  type CatalogEntry,
} from "./chain-catalog";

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

/**
 * Each REST base of the entries that can fail over, with the entries that list
 * it. An entry with a single endpoint (every chain a dApp adds) has nothing to
 * fail over to, and a retired one is never read, so neither is listed.
 */
function buildRestIndex(entries: readonly CatalogEntry[]): Map<string, CatalogEntry[]> {
  const index = new Map<string, CatalogEntry[]>();
  for (const entry of entries) {
    if (entry.status === "killed") continue;
    const bases = restBasesOf(entry);
    if (bases.length < 2) continue;
    for (const base of bases) {
      const owners = index.get(base) ?? [];
      if (!owners.some((owner) => owner.chainId === entry.chainId)) owners.push(entry);
      index.set(base, owners);
    }
  }
  return index;
}

/** Rebuilt when the custom entries change; the built-in catalog does not. */
let indexedCustom: readonly CatalogEntry[] | null = null;
let restIndex = new Map<string, CatalogEntry[]>();

function currentRestIndex(): Map<string, CatalogEntry[]> {
  const custom = getCustomCatalogEntries();
  if (custom !== indexedCustom) {
    restIndex = buildRestIndex(allCatalogEntries());
    indexedCustom = custom;
  }
  return restIndex;
}

/**
 * The entry and base that `url` points under, if it can fail over. The longest
 * listed base the URL starts with decides. A base that two chains list gives
 * null: the URL does not say which chain it reads, and failing over to the
 * other chain's nodes would answer for the wrong network.
 */
function locate(url: string): { entry: CatalogEntry; base: string; path: string } | null {
  const index = currentRestIndex();
  let found: string | null = null;
  for (const base of index.keys()) {
    if (url !== base && !url.startsWith(`${base}/`) && !url.startsWith(`${base}?`)) continue;
    if (found === null || base.length > found.length) found = base;
  }
  const owners = found === null ? undefined : index.get(found);
  if (found === null || owners?.length !== 1) return null;
  return { entry: owners[0], base: found, path: url.slice(found.length) };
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
