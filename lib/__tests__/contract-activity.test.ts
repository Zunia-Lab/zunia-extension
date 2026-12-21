import { bech32 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { messageActivityGlyph } from "../../../zunia-ui/packages/ui/src/wallet/activity";

import { activitySign, describeMessage, describeTx, isSwapTx, parseTxDetail, pickMessage } from "../chain-queries";
import { contractActionWords, contractCallOf, swapOfMemo } from "../contract-calls";
import { identityOf } from "../token-identity";
import { SKIP_ENTRY_POINT } from "../../config/interchain";

const address = (prefix: string, fill: number, size = 20) =>
  bech32.encode(prefix, bech32.toWords(new Uint8Array(size).fill(fill)));

const ME = address("osmo", 1);
const KEEPER = address("osmo", 2);
const RELAYER = address("osmo", 3);
const VALIDATOR = address("osmovaloper", 4);
const DISTRIBUTION = address("osmo", 5);
const POOL = address("osmo", 6, 32);
const CIRCLE = address("osmo", 7, 32);
const TOKEN = address("osmo", 8, 32);
const HUB_ME = address("cosmos", 1);
const SKIP = SKIP_ENTRY_POINT.address;
const USDC_INJ = "ibc/794C7D7F3B857713878A3A1927251FA6AC1EEE520424C1F6FAFE9BA26D476138";
const ATOM_ON_OSMOSIS = "ibc/27394FB092D2ECCD56123C74F36E4C1F926001CEADA9CA97EA622B25F41E5EB2";

const attrs = (pairs: Array<[string, string]>) => pairs.map(([key, value]) => ({ key, value }));
const transfer = (sender: string, recipient: string, amount: string, msgIndex?: number) => ({
  type: "transfer",
  attributes: attrs([
    ["recipient", recipient],
    ["sender", sender],
    ["amount", amount],
    ...(msgIndex === undefined ? [] : ([["msg_index", String(msgIndex)]] as Array<[string, string]>)),
  ]),
});
const ran = (contract: string, msgIndex = 0) => ({
  type: "execute",
  attributes: attrs([
    ["_contract_address", contract],
    ["msg_index", String(msgIndex)],
  ]),
});
/** A tx search row, as SDK 0.50 nodes return it. */
const txRow = (messages: unknown[], events: unknown[] = [], memo = "") => ({
  txhash: "HASH",
  code: 0,
  timestamp: "2026-12-20T10:00:00Z",
  tx: { body: { memo, messages } },
  logs: [],
  events,
});
const execute = (sender: string, contract: string, msg: unknown, funds: unknown[] = []) => ({
  "@type": "/cosmwasm.wasm.v1.MsgExecuteContract",
  sender,
  contract,
  msg,
  funds,
});

describe("the account's own contract calls", () => {
  it("names the action and shows what was attached as paid", () => {
    const row = describeTx(
      txRow([execute(ME, CIRCLE, { deposit_contribution: {} }, [{ denom: "uosmo", amount: "5000000" }])], [ran(CIRCLE)]),
      ME,
      "osmosis-1",
    );
    expect(row).toMatchObject({
      kind: "contract",
      title: "Deposit contribution",
      subtitle: `on ${CIRCLE}`,
      amount: "-5000000",
      denom: "uosmo",
      symbol: "OSMO",
      to: CIRCLE,
      contract: CIRCLE,
      messageType: "MsgExecuteContract",
    });
  });

  it("shows what the contract paid back when nothing was attached", () => {
    const row = describeTx(
      txRow(
        [execute(ME, CIRCLE, { claim_payout: { circle_id: 1 } })],
        [ran(CIRCLE), transfer(CIRCLE, ME, "12000000uosmo", 0)],
      ),
      ME,
      "osmosis-1",
    );
    expect(row).toMatchObject({ kind: "contract", title: "Claim payout", amount: "12000000", from: CIRCLE });
  });

  it("never quotes an action name that is not a plain short name", () => {
    for (const msg of [{ "visit evil.example": {} }, { ["a".repeat(60)]: {} }, { one: {}, two: {} }]) {
      expect(describeMessage(execute(ME, CIRCLE, msg), ME, "osmosis-1").title).toBe("Contract call");
    }
    expect(contractActionWords("joinCircle")).toBe("Join circle");
    expect(contractActionWords("increase-allowance")).toBe("Increase allowance");
  });

  it("reads the ExecuteMsg as base64, as Injective's JSON string, and not at all when encrypted", () => {
    const encoded = Buffer.from(JSON.stringify({ stake: {} })).toString("base64");
    expect(describeMessage(execute(ME, CIRCLE, encoded), ME, "osmosis-1").title).toBe("Stake");
    const compat = {
      "@type": "/injective.wasmx.v1.MsgExecuteContractCompat",
      sender: "inj1me",
      contract: "inj1contract",
      msg: JSON.stringify({ deposit: {} }),
      funds: "1000000inj",
    };
    expect(contractCallOf(compat)).toMatchObject({ action: "deposit", funds: [{ denom: "inj", amount: "1000000" }] });
    expect(describeMessage(compat, "inj1me", "injective-1")).toMatchObject({
      kind: "contract",
      title: "Deposit",
      amount: "-1000000",
      denom: "inj",
    });
    const secret = {
      "@type": "/secret.compute.v1beta1.MsgExecuteContract",
      sender: "secret1me",
      contract: "secret1contract",
      msg: Buffer.from([0, 159, 146, 150]).toString("base64"),
    };
    expect(describeMessage(secret, "secret1me", "secret-4").title).toBe("Private contract call");
  });

  it("reads CW20 and CW721 moves as sends", () => {
    const cw20 = identityOf("osmosis-1", `cw20:${TOKEN}`).ticker;
    expect(
      describeMessage(execute(ME, TOKEN, { transfer: { recipient: KEEPER, amount: "250" } }), ME, "osmosis-1"),
    ).toMatchObject({ kind: "sent", title: `Send ${cw20}`, amount: "-250", denom: `cw20:${TOKEN}`, to: KEEPER });
    // `send` hands the token to a contract; a swap inside reads as a swap.
    const inner = Buffer.from(JSON.stringify({ swap: { belief_price: "1" } })).toString("base64");
    expect(
      describeMessage(execute(ME, TOKEN, { send: { contract: CIRCLE, amount: "250", msg: inner } }), ME, "osmosis-1"),
    ).toMatchObject({ kind: "swap", title: `Swap ${cw20}`, amount: "-250" });
    const plain = Buffer.from(JSON.stringify({ bond: {} })).toString("base64");
    expect(
      describeMessage(execute(ME, TOKEN, { send: { contract: CIRCLE, amount: "250", msg: plain } }), ME, "osmosis-1"),
    ).toMatchObject({ kind: "contract", title: `Send ${cw20} to a contract`, to: CIRCLE });
    expect(
      describeMessage(execute(ME, TOKEN, { transfer_nft: { recipient: KEEPER, token_id: "7" } }), ME, "osmosis-1"),
    ).toMatchObject({ kind: "sent", title: "Send NFT #7", to: KEEPER });
  });

  it("reads contract creation and upgrades", () => {
    expect(
      describeMessage(
        { "@type": "/cosmwasm.wasm.v1.MsgInstantiateContract", sender: ME, code_id: "42", label: "x", msg: {}, funds: [] },
        ME,
        "osmosis-1",
      ),
    ).toMatchObject({ kind: "contract", title: "Create contract", subtitle: "from code #42" });
    expect(
      describeMessage({ "@type": "/cosmwasm.wasm.v1.MsgMigrateContract", sender: ME, contract: CIRCLE, code_id: "43" }, ME, "osmosis-1"),
    ).toMatchObject({ kind: "contract", title: "Upgrade contract", contract: CIRCLE });
    expect(describeMessage({ "@type": "/cosmwasm.wasm.v1.MsgStoreCode", sender: ME }, ME, "osmosis-1").title).toBe(
      "Upload contract code",
    );
  });
});

describe("transactions someone else signed", () => {
  it("reads a keeper's settlement that pays the account as a payout, without their action name", () => {
    const body = txRow(
      [execute(KEEPER, CIRCLE, { claim_your_prize_at_example: {} })],
      [ran(CIRCLE), transfer(CIRCLE, ME, "10000000uosmo", 0)],
    );
    const row = describeTx(body, ME, "osmosis-1");
    expect(row).toMatchObject({
      kind: "contract",
      title: "Receive OSMO from a contract",
      subtitle: `from ${CIRCLE}`,
      amount: "10000000",
      from: CIRCLE,
      to: ME,
      contract: CIRCLE,
    });
    expect(JSON.stringify(row)).not.toMatch(/prize/i);
    // The detail's headline agrees with the row, and its message list does not quote them either.
    const detail = parseTxDetail({ tx: body.tx, tx_response: body }, "osmosis-1", ME);
    expect(detail?.headline).toMatchObject({ kind: "contract", title: "Receive OSMO from a contract", from: CIRCLE });
    expect(detail?.messages[0]).toMatchObject({ kind: "contract", title: "Contract call", from: KEEPER });
    expect(JSON.stringify(detail?.messages)).not.toMatch(/prize/i);
  });

  it("reads a swap's output that Skip pays through ibc-hooks as a swap, not as a client update", () => {
    const packet = {
      "@type": "/ibc.core.channel.v1.MsgRecvPacket",
      signer: RELAYER,
      packet: {
        destination_channel: "channel-0",
        data: Buffer.from(
          JSON.stringify({ denom: "uatom", amount: "49750000", sender: HUB_ME, receiver: SKIP, memo: "{}" }),
        ).toString("base64"),
      },
    };
    const body = txRow(
      [{ "@type": "/ibc.core.client.v1.MsgUpdateClient", signer: RELAYER, client_id: "07-tendermint-1" }, packet],
      [ran(SKIP, 1), transfer(SKIP, ME, `48989977${USDC_INJ}`, 1)],
    );
    expect(describeTx(body, ME, "osmosis-1")).toMatchObject({
      kind: "swap",
      title: "Receive USDC.inj from a swap",
      subtitle: "via Skip Go",
      amount: "48989977",
      denom: USDC_INJ,
      from: SKIP,
    });
  });

  it("keeps a plain delivery a receipt, and a relayer's other work as it was", () => {
    const send = { "@type": "/cosmos.bank.v1beta1.MsgSend", from_address: KEEPER, to_address: ME, amount: [{ denom: "uosmo", amount: "3" }] };
    expect(describeTx(txRow([send], [transfer(KEEPER, ME, "3uosmo", 0)]), ME, "osmosis-1")).toMatchObject({
      kind: "received",
      title: "Receive OSMO",
      amount: "3",
    });
    const update = { "@type": "/ibc.core.client.v1.MsgUpdateClient", signer: RELAYER, client_id: "07-tendermint-1" };
    expect(describeTx(txRow([update]), ME, "osmosis-1")).toMatchObject({ kind: "other", title: "Update Client" });
  });
});

describe("swaps through Skip", () => {
  const skipMemo = (outDenom: string) =>
    JSON.stringify({
      wasm: {
        contract: SKIP,
        msg: {
          swap_and_action: {
            user_swap: {
              swap_exact_asset_in: {
                swap_venue_name: "osmosis-poolmanager",
                operations: [{ pool: "1", denom_in: ATOM_ON_OSMOSIS, denom_out: outDenom }],
              },
            },
            min_asset: { native: { denom: outDenom, amount: "1" } },
            timeout_timestamp: 1,
            post_swap_action: { transfer: { to_address: ME } },
            affiliates: [],
          },
        },
      },
    });
  const hubSwap = (memo: string) => ({
    "@type": "/ibc.applications.transfer.v1.MsgTransfer",
    source_port: "transfer",
    source_channel: "channel-141",
    sender: HUB_ME,
    receiver: SKIP,
    token: { denom: "uatom", amount: "49750000" },
    memo,
  });

  it("reads a transfer whose memo swaps on Osmosis as the swap it is", () => {
    const row = describeTx(txRow([hubSwap(skipMemo(USDC_INJ))]), HUB_ME, "cosmoshub-4");
    expect(row).toMatchObject({
      kind: "swap",
      title: "Swap ATOM for USDC.inj",
      subtitle: "via Skip Go",
      amount: "-49750000",
      channel: "channel-141",
    });
    expect(isSwapTx([hubSwap(skipMemo(USDC_INJ))])).toBe(true);
  });

  it("follows packet-forward hops to the swap, and names no output nothing lists", () => {
    const forwarded = JSON.stringify({
      forward: { receiver: "pfm", port: "transfer", channel: "channel-0", next: JSON.parse(skipMemo(USDC_INJ)) as unknown },
    });
    expect(swapOfMemo(forwarded)).toMatchObject({ contract: SKIP, outDenom: USDC_INJ, venue: "skip" });
    expect(describeTx(txRow([hubSwap(forwarded)]), HUB_ME, "cosmoshub-4")?.title).toBe("Swap ATOM for USDC.inj");
    expect(describeTx(txRow([hubSwap(skipMemo("factory/osmo1nobody/fake"))]), HUB_ME, "cosmoshub-4")?.title).toBe(
      "Swap ATOM",
    );
    // A memo that is plain text, or JSON that swaps nothing, is a transfer.
    expect(swapOfMemo("Swap ATOM · by Zunia-wallet")).toBeNull();
    expect(describeTx(txRow([hubSwap(JSON.stringify({ wasm: { contract: SKIP, msg: { other: {} } } }))]), HUB_ME, "cosmoshub-4")?.kind).toBe("ibc");
  });

  it("reads a swap_and_action call on Osmosis as a swap", () => {
    const call = execute(ME, SKIP, JSON.parse(skipMemo(USDC_INJ)).wasm.msg, [{ denom: "uosmo", amount: "9950000" }]);
    expect(isSwapTx([call])).toBe(true);
    expect(describeTx(txRow([call]), ME, "osmosis-1")).toMatchObject({
      kind: "swap",
      title: "Swap OSMO for USDC.inj",
      subtitle: "via Skip Go",
      amount: "-9950000",
    });
  });
});

describe("rewards and liquidity", () => {
  it("shows the reward a claim paid, from the events", () => {
    const claim = { "@type": "/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward", delegator_address: ME, validator_address: VALIDATOR };
    expect(
      describeTx(txRow([claim], [transfer(DISTRIBUTION, ME, "71384uosmo", 0)]), ME, "osmosis-1"),
    ).toMatchObject({ kind: "claim", title: "Claim rewards", amount: "71384", denom: "uosmo" });
  });

  it("reads Osmosis positions as liquidity, ahead of the swap that zaps into them", () => {
    const swap = {
      "@type": "/osmosis.poolmanager.v1beta1.MsgSwapExactAmountIn",
      sender: ME,
      routes: [{ pool_id: "1", token_out_denom: "uosmo" }],
      token_in: { denom: USDC_INJ, amount: "100" },
      token_out_min_amount: "1",
    };
    const create = {
      "@type": "/osmosis.concentratedliquidity.v1beta1.MsgCreatePosition",
      sender: ME,
      pool_id: "3600",
      tokens_provided: [{ denom: USDC_INJ, amount: "40000000" }],
    };
    expect(pickMessage([swap, create], ME)).toBe(create);
    expect(describeTx(txRow([swap, create]), ME, "osmosis-1")).toMatchObject({
      kind: "swap",
      title: "Add liquidity",
      subtitle: "in pool #3600",
      amount: "-40000000",
    });
    const withdraw = {
      "@type": "/osmosis.concentratedliquidity.v1beta1.MsgWithdrawPosition",
      sender: ME,
      position_id: "15539054",
      liquidity_amount: "1",
    };
    expect(
      describeTx(txRow([withdraw], [transfer(POOL, ME, "40970096uosmo", 0), transfer(ME, KEEPER, "5uosmo", 1)]), ME, "osmosis-1"),
    ).toMatchObject({ title: "Remove liquidity", subtitle: "in position #15539054", amount: "40970096" });
    const collect = [
      { "@type": "/osmosis.concentratedliquidity.v1beta1.MsgCollectSpreadRewards", sender: ME, position_ids: ["1"] },
      { "@type": "/osmosis.concentratedliquidity.v1beta1.MsgCollectIncentives", sender: ME, position_ids: ["1"] },
    ];
    expect(
      describeTx(txRow(collect, [transfer(POOL, ME, "688uion,141853uosmo", 0)]), ME, "osmosis-1"),
    ).toMatchObject({ kind: "claim", title: "Collect pool fees", amount: "141853", denom: "uosmo" });
  });

  it("titles a pool swap by its tokens, not its message type", () => {
    const swap = {
      "@type": "/osmosis.poolmanager.v1beta1.MsgSwapExactAmountIn",
      sender: ME,
      routes: [{ pool_id: "1464", token_out_denom: USDC_INJ }],
      token_in: { denom: "uosmo", amount: "1000000" },
      token_out_min_amount: "1",
    };
    expect(describeMessage(swap, ME, "osmosis-1")).toMatchObject({
      title: "Swap OSMO for USDC.inj",
      subtitle: "in pool #1464",
    });
  });
});

describe("the contract icon", () => {
  it("gives contract messages the file-code icon", () => {
    expect(messageActivityGlyph("MsgExecuteContract")?.iconName).toBe("fileCode");
    expect(messageActivityGlyph("MsgInstantiateContract2")?.iconName).toBe("fileCode");
  });
});

describe("the sign of a history amount", () => {
  it("marks what a contract, a swap or a liquidity withdrawal paid out as money in", () => {
    expect(activitySign({ kind: "contract", amount: "12000000" })).toBe("+");
    expect(activitySign({ kind: "swap", amount: "48989000" })).toBe("+");
    expect(activitySign({ kind: "contract", amount: "-5000000" })).toBe("-");
    expect(activitySign({ kind: "swap", amount: "-49750000" })).toBe("-");
    // A call that moved nothing has no amount, so no sign.
    expect(activitySign({ kind: "contract" })).toBe("");
    // Staking moves value between the account's own balances.
    expect(activitySign({ kind: "staking", amount: "2000000" })).toBe("");
  });
});
