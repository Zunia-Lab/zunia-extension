/**
 * History rows name the vouchers they mention even when the account no
 * longer holds them. The balance reader walks the trace of held vouchers
 * only, so a coin sent away entirely used to read in base units with its
 * hash (`-52875075958703384 base units ibc/8EC2…`).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const ME_OSMO = "osmo1qyqszqgpqyqszqgpqyqszqgpqyqszqgpjnp7du";
const INJ_RECEIVER = "inj1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq";

vi.mock("../token-identity", async (importOriginal) => {
  const real = await importOriginal<typeof import("../token-identity")>();
  // The trace walk without the network: channel-9999, a channel no table
  // lists, leads to Injective, and a voucher of anything else is not found.
  const traced = real.ibcDenomFor("transfer/channel-9999", "inj");
  return {
    ...real,
    identifyHeld: vi.fn((chainId: string, denoms: readonly string[]) =>
      real.identifyHeld(chainId, denoms, {
        resolver: {
          identifyDenoms: async (_chainId: string, wanted: readonly string[]) =>
            new Map(
              wanted
                .filter((denom) => denom === traced)
                .map((denom) => [denom, { originChainId: "injective-1", baseDenom: "inj", path: "transfer/channel-9999" }]),
            ),
        } as never,
      }),
    ),
  };
});

function ibcSend(hash: string, denom: string, amount: string) {
  return {
    txhash: hash,
    code: 0,
    timestamp: "2026-12-19T10:00:00Z",
    tx: {
      body: {
        messages: [
          {
            "@type": "/ibc.applications.transfer.v1.MsgTransfer",
            source_port: "transfer",
            source_channel: "channel-9999",
            token: { denom, amount },
            sender: ME_OSMO,
            receiver: INJ_RECEIVER,
            timeout_height: { revision_number: "0", revision_height: "0" },
            timeout_timestamp: "1791202200000000000",
          },
        ],
      },
    },
  };
}

function stubWallet(txs: unknown[]) {
  const store = new Map<string, unknown>([["zunia.settings", { liveBalances: true }]]);
  vi.stubGlobal("browser", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store.get(key) }),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) store.set(key, value);
        },
      },
      onChanged: { addListener: () => undefined },
    },
    permissions: { contains: async () => true },
  });
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname !== "/cosmos/tx/v1beta1/txs") throw new Error(`unexpected ${url.href}`);
    return new Response(JSON.stringify({ tx_responses: txs }), { status: 200 });
  });
}

describe("fetchActivity and vouchers the account no longer holds", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("walks the trace of a voucher the history mentions, then names its rows", async () => {
    const { ibcDenomFor, identifyHeld } = await import("../token-identity");
    const voucher = ibcDenomFor("transfer/channel-9999", "inj");
    stubWallet([ibcSend("SEND", voucher, "52875075958703384")]);

    const { fetchActivity, activityAmount } = await import("../chain-queries");
    const [row] = await fetchActivity("osmosis-1", ME_OSMO);

    expect(identifyHeld).toHaveBeenCalledWith("osmosis-1", [voucher]);
    // Named INJ, with the short hash an unlisted path adds so it cannot pass
    // for the listed INJ.
    expect(row?.title).toMatch(/^Send INJ(·[0-9A-F]{4})? over IBC$/);
    expect(row).toMatchObject({ denom: voucher, decimals: 18 });
    expect(row?.provenance).not.toBe("unknown");
    expect(activityAmount(row!, "history")?.text).not.toContain("base units");
  });

  it("keeps a voucher nothing traces in base units, without failing the history", async () => {
    const { identifyHeld } = await import("../token-identity");
    const unknown = "ibc/0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF";
    stubWallet([ibcSend("SEND", unknown, "5000")]);

    const { fetchActivity, activityAmount } = await import("../chain-queries");
    const [row] = await fetchActivity("osmosis-1", ME_OSMO);

    expect(identifyHeld).toHaveBeenCalledWith("osmosis-1", [unknown]);
    expect(row).toMatchObject({ denom: unknown, provenance: "unknown" });
    expect(activityAmount(row!, "history")?.text).toContain("base units");
  });
});
