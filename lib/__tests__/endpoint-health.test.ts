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
