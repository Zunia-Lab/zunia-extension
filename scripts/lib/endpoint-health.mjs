/**
 * Endpoint health for the chain catalog generator.
 *
 * For each chain: candidates are the endpoint the registry copy ships, then the
 * addresses cosmos/chain-registry lists for the same chain id, in registry
 * order. A candidate counts as live only when it answers for the right chain id
 * and its latest block is recent: a node can answer 200 while serving another
 * chain (a shared host) or while halted.
 *
 * Pure of I/O apart from the injected `fetchFn`, so the selection is testable
 * with a stub.
 */

export const PROBE_TIMEOUT_MS = 8_000;
export const MAX_BLOCK_AGE_MS = 2 * 60 * 60 * 1000;
export const MAX_FALLBACKS = 3;
/** Registry lists can run past twenty hosts; the first dozen are plenty. */
export const MAX_CANDIDATES = 12;

/** Trailing slash and the default https port carry no meaning; hosts compare without them. */
export function normalizeEndpoint(url) {
  if (typeof url !== "string") return "";
  return url.trim().replace(/:443(?=\/|$)/, "").replace(/\/+$/, "");
}

/** Registry `apis.rest` / `apis.rpc` addresses that are https, deduplicated, in order. */
export function registryAddresses(rows) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const address = normalizeEndpoint(row?.address);
    if (!address.startsWith("https://") || seen.has(address)) continue;
    seen.add(address);
    out.push(address);
  }
  return out;
}

function blockAgeMs(time, now) {
  const at = Date.parse(time);
  return Number.isFinite(at) ? now - at : Number.POSITIVE_INFINITY;
}

async function getJson(fetchFn, url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      signal: ctrl.signal,
      headers: { accept: "application/json", "user-agent": "zunia-chain-catalog" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** True when `base` serves `chainId` with a block under two hours old. */
export async function probeRest(base, chainId, { fetchFn = fetch, now = Date.now(), timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const body = await getJson(
    fetchFn,
    `${normalizeEndpoint(base)}/cosmos/base/tendermint/v1beta1/blocks/latest`,
    timeoutMs,
  );
  const header = (body?.block ?? body?.sdk_block)?.header;
  if (!header || header.chain_id !== chainId) return false;
  return blockAgeMs(header.time, now) <= MAX_BLOCK_AGE_MS;
}

/** True when the RPC at `base` reports `chainId` with a block under two hours old. */
export async function probeRpc(base, chainId, { fetchFn = fetch, now = Date.now(), timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const body = await getJson(fetchFn, `${normalizeEndpoint(base)}/status`, timeoutMs);
  const result = body?.result ?? body;
  if (result?.node_info?.network !== chainId) return false;
  return blockAgeMs(result?.sync_info?.latest_block_time, now) <= MAX_BLOCK_AGE_MS;
}

/** Candidate list: the current endpoint first, then registry addresses, no duplicates. */
export function candidatesFor(current, registryList) {
  const out = [];
  const seen = new Set();
  const push = (url) => {
    const key = normalizeEndpoint(url);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(url);
  };
  push(current);
  for (const url of registryList) push(url);
  return out.slice(0, MAX_CANDIDATES);
}

/**
 * Walks candidates in order and returns the live ones, stopping once the
 * primary plus its fallbacks are found. `check(url)` resolves to a boolean.
 */
export async function liveCandidates(candidates, check) {
  const live = [];
  for (const url of candidates) {
    if (live.length > MAX_FALLBACKS) break;
    if (await check(url)) live.push(url);
  }
  return live;
}

/**
 * One kind of endpoint (rest or rpc): the current one stays primary while it
 * is live, otherwise the first live candidate takes over. Nothing live keeps
 * the current value and reports `live: false`.
 */
export function chooseEndpoints(current, candidates, liveList) {
  if (liveList.length === 0) return { primary: current, fallbacks: [], live: false };
  const currentKey = normalizeEndpoint(current);
  const currentLive = liveList.find((url) => normalizeEndpoint(url) === currentKey);
  const primary = currentLive ? current : liveList[0];
  const primaryKey = normalizeEndpoint(primary);
  const fallbacks = candidates
    .filter((url) => liveList.includes(url) && normalizeEndpoint(url) !== primaryKey)
    .slice(0, MAX_FALLBACKS)
    .map((url) => normalizeEndpoint(url));
  return { primary, fallbacks, live: true };
}

/**
 * Health fields for one chain.
 *
 * @param {{chainId: string, rest?: string, rpc?: string}} chain
 * @param {{status?: string, rest: string[], rpc: string[]} | undefined} registry
 * @param {{rest: (url: string, chainId: string) => Promise<boolean>, rpc: (url: string, chainId: string) => Promise<boolean>}} probes
 */
export async function resolveChainEndpoints(chain, registry, probes) {
  if (registry?.status === "killed") {
    // Officially shut down: no node worth asking, and nothing to fail over to.
    return { rest: chain.rest, rpc: chain.rpc, restFallbacks: [], rpcFallbacks: [], status: "killed" };
  }
  const restCandidates = candidatesFor(chain.rest, registry?.rest ?? []);
  const rpcCandidates = candidatesFor(chain.rpc, registry?.rpc ?? []);
  const [restLive, rpcLive] = await Promise.all([
    liveCandidates(restCandidates, (url) => probes.rest(url, chain.chainId)),
    liveCandidates(rpcCandidates, (url) => probes.rpc(url, chain.chainId)),
  ]);
  const rest = chooseEndpoints(chain.rest, restCandidates, restLive);
  const rpc = chooseEndpoints(chain.rpc, rpcCandidates, rpcLive);
  return {
    rest: rest.primary,
    rpc: rpc.primary,
    restFallbacks: rest.fallbacks,
    rpcFallbacks: rpc.fallbacks,
    status: rest.live ? "live" : "unreachable",
  };
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, () => worker()),
  );
  return out;
}

/** Serialises requests to one host so a shared provider is not hit in parallel. */
export function hostGate() {
  const tails = new Map();
  return async function gated(url, task) {
    let host = url;
    try {
      host = new URL(url).host;
    } catch {
      /* keep the raw string as the key */
    }
    const previous = tails.get(host) ?? Promise.resolve();
    const run = previous.then(task, task);
    tails.set(host, run.catch(() => undefined));
    return run;
  };
}
