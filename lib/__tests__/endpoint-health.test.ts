import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script helper with no type declarations
import * as health from "../../scripts/lib/endpoint-health.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const fresh = "2026-12-18T11:59:30Z";
const old = "2026-12-18T08:00:00Z";

type Stub = Record<string, unknown>;
function stubFetch(map: Stub) {
  return async (url: string) => {
    if (!(url in map)) throw new Error("ECONNREFUSED");
    const body = map[url];
    if (body === 503) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  };
}
const block = (chainId: string, time = fresh) => ({ block: { header: { chain_id: chainId, time } } });
const status = (network: string, time = fresh) => ({
  result: { node_info: { network }, sync_info: { latest_block_time: time } },
});
const L = "/cosmos/base/tendermint/v1beta1/blocks/latest";

describe("probes", () => {
  it("accepts a fresh block for the right chain", async () => {
    const fetchFn = stubFetch({ [`https://a${L}`]: block("x-1") });
    expect(await health.probeRest("https://a/", "x-1", { fetchFn, now: NOW })).toBe(true);
  });
  it("rejects another chain's id, a stale block, an error status and a dead host", async () => {
    const fetchFn = stubFetch({
      [`https://wrong${L}`]: block("celestia"),
      [`https://stale${L}`]: block("x-1", old),
      [`https://err${L}`]: 503,
    });
    for (const host of ["wrong", "stale", "err", "gone"]) {
      expect(await health.probeRest(`https://${host}`, "x-1", { fetchFn, now: NOW })).toBe(false);
    }
  });
  it("reads rpc /status", async () => {
    const fetchFn = stubFetch({ "https://r/status": status("x-1"), "https://s/status": status("x-1", old) });
    expect(await health.probeRpc("https://r", "x-1", { fetchFn, now: NOW })).toBe(true);
    expect(await health.probeRpc("https://s", "x-1", { fetchFn, now: NOW })).toBe(false);
  });
});

function probesFor(live: Set<string>) {
  const check = async (url: string) => live.has(url);
  return { rest: check, rpc: check };
}

describe("resolveChainEndpoints", () => {
  const registry = {
    rest: ["https://r1", "https://r2", "https://r3", "https://r4", "https://r5"],
    rpc: ["https://p1", "https://p2"],
  };
  const chain = { chainId: "x-1", rest: "https://old", rpc: "https://oldrpc" };

  it("keeps a live current endpoint and lists up to three other live ones in registry order", async () => {
    const live = new Set(["https://old", "https://r2", "https://r3", "https://r4", "https://r5", "https://oldrpc"]);
    const out = await health.resolveChainEndpoints(chain, registry, probesFor(live));
    expect(out).toMatchObject({
      rest: "https://old",
      restFallbacks: ["https://r2", "https://r3", "https://r4"],
      rpc: "https://oldrpc",
      rpcFallbacks: [],
      status: "live",
    });
  });
  it("replaces a dead current endpoint with the first live candidate", async () => {
    const live = new Set(["https://r2", "https://r3", "https://p2"]);
    const out = await health.resolveChainEndpoints(chain, registry, probesFor(live));
    expect(out).toMatchObject({
      rest: "https://r2",
      restFallbacks: ["https://r3"],
      rpc: "https://p2",
      status: "live",
    });
  });
  it("keeps the current endpoints and reports unreachable when nothing answers", async () => {
    const out = await health.resolveChainEndpoints(chain, registry, probesFor(new Set()));
    expect(out).toMatchObject({ rest: "https://old", rpc: "https://oldrpc", restFallbacks: [], status: "unreachable" });
  });
  it("marks a chain killed in cosmos/chain-registry without probing it", async () => {
    let probed = 0;
    const probes = { rest: async () => (probed++, true), rpc: async () => (probed++, true) };
    const out = await health.resolveChainEndpoints(chain, { ...registry, status: "killed" }, probes);
    expect(out.status).toBe("killed");
    expect(out.rest).toBe("https://old");
    expect(probed).toBe(0);
  });
  it("treats a trailing slash and :443 as the same host", async () => {
    const reg = { rest: ["https://old:443/", "https://r1"], rpc: [] };
    const out = await health.resolveChainEndpoints(chain, reg, probesFor(new Set(["https://old", "https://r1", "https://oldrpc"])));
    expect(out.rest).toBe("https://old");
    expect(out.restFallbacks).toEqual(["https://r1"]);
  });
});

describe("registryAddresses", () => {
  it("keeps https only, normalised and unique", () => {
    expect(
      health.registryAddresses([
        { address: "https://a:443/" },
        { address: "http://b" },
        { address: "https://a" },
        { address: "https://c/rpc" },
      ]),
    ).toEqual(["https://a", "https://c/rpc"]);
  });
});

describe("withRetries", () => {
  const sleeps: number[] = [];
  const opts = { timeouts: [8000, 15000, 15000], backoffMs: [500, 1500], sleep: async (ms: number) => void sleeps.push(ms) };

  it("retries a failed probe with a longer timeout and a short backoff, and passes on a later success", async () => {
    sleeps.length = 0;
    const seen: number[] = [];
    const fake = async (_u: string, _c: string, o: { timeoutMs: number }) => (seen.push(o.timeoutMs), seen.length === 3);
    expect(await health.withRetries(fake, opts)("https://a", "x-1")).toBe(true);
    expect(seen).toEqual([8000, 15000, 15000]);
    expect(sleeps).toEqual([500, 1500]);
  });
  it("does not retry after a success", async () => {
    let calls = 0;
    const fake = async () => (calls++, true);
    expect(await health.withRetries(fake, opts)("https://a", "x-1")).toBe(true);
    expect(calls).toBe(1);
  });
  it("counts an endpoint dead only when every attempt fails, including thrown errors", async () => {
    let calls = 0;
    const fake = async () => {
      calls++;
      if (calls === 2) throw new Error("boom");
      return false;
    };
    expect(await health.withRetries(fake, opts)("https://a", "x-1")).toBe(false);
    expect(calls).toBe(3);
  });
});

describe("stable resolution", () => {
  const registry = { rest: ["https://r1", "https://r2", "https://r3", "https://r4", "https://r5"], rpc: ["https://p1"] };
  const chain = (previous: object) => ({ chainId: "x-1", rest: "https://reg", rpc: "https://regrpc", previous });
  const prev = {
    rest: "https://cur",
    rpc: "https://currpc",
    restFallbacks: ["https://f2", "https://f1"],
    rpcFallbacks: [],
  };
  const all = (urls: string[]) => probesFor(new Set([...urls, "https://currpc"]));

  it("keeps the current primary while it passes, even when a registry candidate also passes", async () => {
    const out = await health.resolveChainEndpoints(chain(prev), registry, all(["https://cur", "https://r1", "https://f1"]));
    expect(out.rest).toBe("https://cur");
    expect(out.status).toBe("live");
  });
  it("replaces a dead primary by the first healthy existing fallback, then registry order", async () => {
    const out = await health.resolveChainEndpoints(chain(prev), registry, all(["https://f1", "https://r1", "https://r3"]));
    expect(out.rest).toBe("https://f1");
    expect(out.restFallbacks).toEqual(["https://r1", "https://r3"]);
    const out2 = await health.resolveChainEndpoints(chain(prev), registry, all(["https://r2", "https://r1"]));
    expect(out2.rest).toBe("https://r1");
  });
  it("merges fallbacks: existing order kept, dead dropped, new healthy appended in registry order, capped", async () => {
    const live = ["https://cur", "https://f1", "https://f2", "https://r1", "https://r2"];
    const out = await health.resolveChainEndpoints(chain(prev), registry, all(live));
    expect(out.restFallbacks).toEqual(["https://f2", "https://f1", "https://r1"]);
    const out2 = await health.resolveChainEndpoints(chain(prev), registry, all(["https://cur", "https://f1", "https://r2", "https://r1"]));
    expect(out2.restFallbacks).toEqual(["https://f1", "https://r1", "https://r2"]);
  });
  it("gives the same answer however the probe timing falls", async () => {
    const live = new Set(["https://cur", "https://f1", "https://r3", "https://currpc"]);
    const a = await health.resolveChainEndpoints(chain(prev), registry, probesFor(live));
    const slow = async (url: string) => {
      await new Promise((r) => setTimeout(r, url.length % 3));
      return live.has(url);
    };
    const b = await health.resolveChainEndpoints(chain(prev), registry, { rest: slow, rpc: slow });
    expect(b).toEqual(a);
  });
  it("goes unreachable only when every candidate is dead, and live again as soon as one answers", async () => {
    const dead = await health.resolveChainEndpoints(chain(prev), registry, probesFor(new Set()));
    expect(dead).toMatchObject({ status: "unreachable", rest: "https://cur", restFallbacks: [] });
    const back = await health.resolveChainEndpoints(chain(prev), registry, probesFor(new Set(["https://r4"])));
    expect(back).toMatchObject({ status: "live", rest: "https://r4" });
  });
  it("retries inside the resolver path: one flaky miss does not replace the primary", async () => {
    const calls = new Map<string, number>();
    const flaky = async (url: string) => {
      const n = (calls.get(url) ?? 0) + 1;
      calls.set(url, n);
      return url === "https://cur" ? n >= 2 : url === "https://currpc";
    };
    const wrapped = health.withRetries(flaky, { timeouts: [1, 1, 1], backoffMs: [0, 0], sleep: async () => {} });
    const out = await health.resolveChainEndpoints(chain(prev), registry, { rest: wrapped, rpc: wrapped });
    expect(out.rest).toBe("https://cur");
  });
  it("keeps killed as it is", async () => {
    const out = await health.resolveChainEndpoints(chain(prev), { ...registry, status: "killed" }, probesFor(new Set()));
    expect(out).toMatchObject({ status: "killed", rest: "https://reg", restFallbacks: [] });
  });
});

describe("parsePreviousCatalog", () => {
  it("reads rest, rpc, fallbacks and status per chain", () => {
    const text = [
      `  { chainId: "a-1", coinType: 60, rpc: "https://p", rest: "https://r", rpcFallbacks: ["https://p2"], restFallbacks: ["https://r2","https://r3"], status: "live", inCosmosRegistry: true },`,
      `  { chainId: "b-1", coinType: 118, inCosmosRegistry: false },`,
    ].join("\n");
    const m = health.parsePreviousCatalog(text);
    expect(m.get("a-1")).toEqual({
      rest: "https://r",
      rpc: "https://p",
      restFallbacks: ["https://r2", "https://r3"],
      rpcFallbacks: ["https://p2"],
      status: "live",
    });
    expect(m.get("b-1")).toMatchObject({ rest: undefined, restFallbacks: [] });
  });
});
