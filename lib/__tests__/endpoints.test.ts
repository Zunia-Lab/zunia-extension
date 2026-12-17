import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN_CATALOG, setCustomCatalogEntries, type CatalogEntry } from "../chain-catalog";
import { failoverFetch, forgetWorkingEndpoints, isRetiredChain, orderedRestBases, restBasesOf } from "../endpoints";

const entry: CatalogEntry = {
  chainId: "test-failover-1",
  chainName: "Test",
  bech32Prefix: "t",
  coinType: 118,
  network: "mainnet",
  coinDenom: "T",
  coinMinimalDenom: "ut",
  coinDecimals: 6,
  feeDenom: "T",
  feeMinimalDenom: "ut",
  feeDecimals: 6,
  rest: "https://a.example/",
  restFallbacks: ["https://b.example", "https://c.example"],
};

function respond(status: number) {
  return new Response("{}", { status });
}

describe("failoverFetch", () => {
  beforeEach(() => {
    forgetWorkingEndpoints();
    setCustomCatalogEntries([entry, { ...entry, chainId: "test-retired-1", status: "killed", rest: "https://dead.example", restFallbacks: [] }]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setCustomCatalogEntries([]);
  });

  it("moves to the next endpoint on a network error and a 5xx, then remembers the winner", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.startsWith("https://a.example")) throw new TypeError("network");
      if (url.startsWith("https://b.example")) return respond(502);
      return respond(200);
    });
    const res = await failoverFetch("https://a.example/cosmos/x?y=1");
    expect(res.status).toBe(200);
    expect(calls).toEqual([
      "https://a.example/cosmos/x?y=1",
      "https://b.example/cosmos/x?y=1",
      "https://c.example/cosmos/x?y=1",
    ]);
    expect(orderedRestBases(entry)[0]).toBe("https://c.example");

    calls.length = 0;
    await failoverFetch("https://a.example/cosmos/z");
    expect(calls).toEqual(["https://c.example/cosmos/z"]);
  });

  it("does not fail over on a 4xx, which is an answer", async () => {
    const fetchMock = vi.fn(async () => respond(404));
    vi.stubGlobal("fetch", fetchMock);
    const res = await failoverFetch("https://a.example/cosmos/x");
    expect(res.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("times out one attempt and tries the next", async () => {
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      url.startsWith("https://a.example")
        ? new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
        : Promise.resolve(respond(200)),
    );
    const res = await failoverFetch("https://a.example/p", {}, 20);
    expect(res.status).toBe(200);
  });

  it("throws the last error when nothing answers, and returns the last 5xx otherwise", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("down");
    });
    await expect(failoverFetch("https://a.example/p")).rejects.toThrow("down");
    vi.stubGlobal("fetch", async () => respond(503));
    expect((await failoverFetch("https://a.example/p")).status).toBe(503);
  });

  it("never contacts a host outside the catalog entry's list", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (calls.push(url), respond(200)));
    await failoverFetch("https://elsewhere.example/p");
    expect(calls).toEqual(["https://elsewhere.example/p"]);
  });

  it("reads a base two chains list as is: the URL does not say which chain it reads", async () => {
    setCustomCatalogEntries([
      { ...entry, chainId: "one-1", rest: "https://shared.example/", restFallbacks: ["https://one.example"] },
      { ...entry, chainId: "two-1", rest: "https://shared.example", restFallbacks: ["https://two.example"] },
    ]);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (calls.push(url), respond(503)));
    expect((await failoverFetch("https://shared.example/cosmos/x")).status).toBe(503);
    expect(calls).toEqual(["https://shared.example/cosmos/x"]);
  });

  it("lets the longest listed base decide", async () => {
    setCustomCatalogEntries([
      { ...entry, chainId: "host-1", rest: "https://node.example", restFallbacks: ["https://host.example"] },
      { ...entry, chainId: "path-1", rest: "https://node.example/path", restFallbacks: ["https://path.example"] },
    ]);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return url.startsWith("https://node.example") ? respond(503) : respond(200);
    });
    await failoverFetch("https://node.example/path/cosmos/x");
    expect(calls).toEqual(["https://node.example/path/cosmos/x", "https://path.example/cosmos/x"]);
  });

  it("keeps failing a chain over when a dApp adds another chain on the same endpoint", async () => {
    setCustomCatalogEntries([entry, { ...entry, chainId: "copy-1", restFallbacks: [] }]);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return url.startsWith("https://a.example") ? respond(503) : respond(200);
    });
    expect((await failoverFetch("https://a.example/cosmos/x")).status).toBe(200);
    expect(calls).toEqual(["https://a.example/cosmos/x", "https://b.example/cosmos/x"]);
  });

  it("never fails a built-in chain over to another chain's nodes", async () => {
    setCustomCatalogEntries([]);
    for (const chain of CHAIN_CATALOG) {
      if (chain.status === "killed") continue;
      const own = restBasesOf(chain);
      for (const base of own) {
        const calls: string[] = [];
        vi.stubGlobal("fetch", async (url: string) => {
          calls.push(url);
          throw new TypeError("down");
        });
        await failoverFetch(`${base}/cosmos/x`, {}, 5).catch(() => undefined);
        for (const call of calls) {
          expect(own.some((b) => call === `${b}/cosmos/x`), `${call} for ${chain.chainId}`).toBe(true);
        }
      }
    }
  });

  it("reports retired chains", () => {
    expect(isRetiredChain("test-retired-1")).toBe(true);
    expect(isRetiredChain("test-failover-1")).toBe(false);
  });
});
