import { describe, expect, it } from "vitest";

import { contractAddressesOf, incomingCoins, parseCoins, readTxTransfers } from "../tx-events";

const ME = "osmo1me";
const POOL = "osmo1pool";
const FEES = "osmo1feecollector";
const CONTRACT = "osmo1contract";

const b64 = (value: string) => Buffer.from(value).toString("base64");
const attrs = (pairs: Array<[string, string]>) => pairs.map(([key, value]) => ({ key, value }));

describe("parseCoins", () => {
  it("reads the coin lists events and compat funds write", () => {
    expect(parseCoins("5uatom,12ibc/27394FB0,7factory/osmo1x/alloyed/allUSDC")).toEqual([
      { amount: "5", denom: "uatom" },
      { amount: "12", denom: "ibc/27394FB0" },
      { amount: "7", denom: "factory/osmo1x/alloyed/allUSDC" },
    ]);
    expect(parseCoins("1000000000000000000inj")).toEqual([{ amount: "1000000000000000000", denom: "inj" }]);
    // Empty, zero and malformed entries are dropped.
    expect(parseCoins("")).toEqual([]);
    expect(parseCoins("0uatom,abc,5")).toEqual([]);
  });
});

describe("readTxTransfers", () => {
  it("reads SDK 0.50 flat events, each tagged with its message", () => {
    const tx = {
      logs: [],
      events: [
        // The fee: no msg_index.
        { type: "transfer", attributes: attrs([["recipient", FEES], ["sender", ME], ["amount", "500uosmo"]]) },
        {
          type: "transfer",
          attributes: attrs([["recipient", ME], ["sender", POOL], ["amount", "7uosmo,9uion"], ["msg_index", "1"]]),
        },
      ],
    };
    expect(readTxTransfers(tx)).toEqual([
      { sender: ME, recipient: FEES, coins: [{ amount: "500", denom: "uosmo" }], msgIndex: null },
      {
        sender: POOL,
        recipient: ME,
        coins: [
          { amount: "7", denom: "uosmo" },
          { amount: "9", denom: "uion" },
        ],
        msgIndex: 1,
      },
    ]);
  });

  it("reads every movement of a merged log event, in order", () => {
    // SDK ≤ 0.46 merges a message's transfers into one event with repeated keys.
    const tx = {
      logs: [
        {
          msg_index: 0,
          events: [
            {
              type: "transfer",
              attributes: attrs([
                ["recipient", CONTRACT],
                ["sender", ME],
                ["amount", "100uosmo"],
                ["recipient", ME],
                ["sender", CONTRACT],
                ["amount", "40uion"],
              ]),
            },
          ],
        },
      ],
      // A node that also fills the flat list: logs win, nothing counts twice.
      events: [{ type: "transfer", attributes: attrs([["recipient", ME], ["sender", CONTRACT], ["amount", "40uion"]]) }],
    };
    expect(readTxTransfers(tx).map((transfer) => [transfer.sender, transfer.recipient, transfer.coins[0]?.amount])).toEqual([
      [ME, CONTRACT, "100"],
      [CONTRACT, ME, "40"],
    ]);
  });

  it("decodes a node's base64 events, and leaves plain ones alone", () => {
    const encoded = {
      tx_response: {
        events: [
          {
            type: "transfer",
            attributes: [
              { key: b64("recipient"), value: b64(ME) },
              { key: b64("sender"), value: b64(POOL) },
              { key: b64("amount"), value: b64("3uosmo") },
            ],
          },
        ],
      },
    };
    expect(readTxTransfers(encoded)).toEqual([
      { sender: POOL, recipient: ME, coins: [{ amount: "3", denom: "uosmo" }], msgIndex: null },
    ]);
  });

  it("reads nothing from a body without events", () => {
    expect(readTxTransfers(null)).toEqual([]);
    expect(readTxTransfers({ tx_response: { events: "no" } })).toEqual([]);
  });
});

describe("contractAddressesOf", () => {
  it("collects the contracts wasm events name", () => {
    const tx = {
      events: [
        { type: "execute", attributes: attrs([["_contract_address", CONTRACT]]) },
        { type: "wasm-payout", attributes: attrs([["_contract_address", "osmo1other"], ["action", "tick"]]) },
        { type: "transfer", attributes: attrs([["_contract_address", "osmo1notacontract"]]) },
      ],
    };
    expect([...contractAddressesOf(tx)]).toEqual([CONTRACT, "osmo1other"]);
  });
});

describe("incomingCoins", () => {
  const transfers = [
    { sender: CONTRACT, recipient: ME, coins: [{ denom: "uion", amount: "4" }], msgIndex: 0 },
    { sender: POOL, recipient: ME, coins: [{ denom: "uosmo", amount: "6" }], msgIndex: 1 },
    { sender: CONTRACT, recipient: ME, coins: [{ denom: "uion", amount: "5" }], msgIndex: 1 },
    { sender: ME, recipient: ME, coins: [{ denom: "uosmo", amount: "99" }], msgIndex: 1 },
    { sender: ME, recipient: FEES, coins: [{ denom: "uosmo", amount: "1" }], msgIndex: null },
  ];

  it("sums what the account received per denom, never what it sent itself", () => {
    expect(incomingCoins(transfers, ME)).toEqual([
      { denom: "uion", amount: "9", sender: CONTRACT },
      { denom: "uosmo", amount: "6", sender: POOL },
    ]);
  });

  it("narrows to one message and to some senders", () => {
    expect(incomingCoins(transfers, ME, { msgIndex: 1 })).toEqual([
      { denom: "uosmo", amount: "6", sender: POOL },
      { denom: "uion", amount: "5", sender: CONTRACT },
    ]);
    expect(incomingCoins(transfers, ME, { from: (sender) => sender === CONTRACT })).toEqual([
      { denom: "uion", amount: "9", sender: CONTRACT },
    ]);
  });

  it("reads the whole transaction when the node does not say which message moved what", () => {
    const untagged = transfers.map((transfer) => ({ ...transfer, msgIndex: null }));
    expect(incomingCoins(untagged, ME, { msgIndex: 1 })).toHaveLength(2);
  });
});
