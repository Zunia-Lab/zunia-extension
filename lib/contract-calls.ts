/**
 * Reading a smart-contract call for the history: which action it ran, what
 * it attached, and whether it swaps.
 *
 * Only the signer's own call is ever put into words. An action name or label
 * written by someone else (a keeper paying out, a stranger's airdrop) never
 * becomes a title, because a contract can name an action anything, phishing
 * text included; those rows say only what the chain recorded.
 */

import { decodeBase64Utf8 } from "@zunialab/interchain";

import {
  SKIP_ENTRY_POINT,
  SKIP_IBC_ADAPTER,
  SKIP_POOLMANAGER_ADAPTER,
  XCS_CONTRACT_CANDIDATES,
} from "../config/interchain";
import { parseCoins, type TxCoin } from "./tx-events";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/** A contract this wallet can name, because its own swaps run through it. */
export interface KnownContract {
  readonly name: string;
  /** It swaps: a coin it pays out is a swap's output. */
  readonly swap: boolean;
}

/**
 * Contracts named in the history, by exact address. Only contracts whose
 * address this codebase already trusts for its own swaps (config/interchain.ts),
 * so a look-alike can never borrow a name.
 */
export const KNOWN_CONTRACTS: ReadonlyMap<string, KnownContract> = new Map<string, KnownContract>([
  [SKIP_ENTRY_POINT.address, { name: "Skip Go", swap: true }],
  [SKIP_POOLMANAGER_ADAPTER, { name: "Skip Go", swap: true }],
  [SKIP_IBC_ADAPTER, { name: "Skip Go", swap: true }],
  ...XCS_CONTRACT_CANDIDATES.map((address): [string, KnownContract] => [
    address,
    { name: "Osmosis swaps", swap: true },
  ]),
]);

/** Message types that execute a contract: CosmWasm, and Injective's compat form. */
const EXECUTE_TYPE = /\.(MsgExecuteContract|MsgExecuteContractCompat)$/;

/** An action name short and plain enough to put in a title. */
const ACTION_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

/** One contract call, as the history reads it. */
export interface ContractCall {
  readonly contract: string;
  readonly sender: string;
  /** The ExecuteMsg's single top-level key when it is a plain name, else `""`. */
  readonly action: string;
  /** The value under that key. */
  readonly args: Record<string, unknown> | null;
  /** Coins attached to the call. */
  readonly funds: readonly TxCoin[];
  /** The message could not be read (Secret Network encrypts it). */
  readonly unreadable: boolean;
}

/**
 * A JSON object from a message field: an object (a node's JSON), base64 of
 * JSON (CosmWasm's bytes), or a JSON string (Injective's compat message).
 */
export function jsonObjectOf(raw: unknown): Record<string, unknown> | null {
  const direct = asRecord(raw);
  if (direct) return direct;
  if (typeof raw !== "string" || raw === "") return null;
  for (const read of [(value: string) => value, decodeBase64Utf8]) {
    try {
      const parsed = asRecord(JSON.parse(read(raw)) as unknown);
      if (parsed) return parsed;
    } catch {
      // Try the next spelling.
    }
  }
  return null;
}

function coinsOf(raw: unknown): TxCoin[] {
  if (typeof raw === "string") return parseCoins(raw);
  const coins: TxCoin[] = [];
  for (const row of Array.isArray(raw) ? raw : []) {
    const coin = asRecord(row);
    const denom = text(coin?.denom);
    const amount = text(coin?.amount).split(".")[0] ?? "";
    if (denom && /^\d+$/.test(amount) && amount !== "0") coins.push({ denom, amount });
  }
  return coins;
}

export function isContractCall(type: string): boolean {
  return EXECUTE_TYPE.test(type);
}

/** The call a message makes, or `null` when it executes no contract. */
export function contractCallOf(message: Record<string, unknown>): ContractCall | null {
  if (!isContractCall(text(message["@type"]))) return null;
  // Terra's old spelling kept the ExecuteMsg in `execute_msg` and coins in `coins`.
  const raw = message.msg ?? message.execute_msg;
  const body = jsonObjectOf(raw);
  const keys = body ? Object.keys(body) : [];
  const key = keys.length === 1 ? (keys[0] ?? "") : "";
  const action = ACTION_NAME.test(key) ? key : "";
  return {
    contract: text(message.contract),
    sender: text(message.sender),
    action,
    args: action && body ? asRecord(body[action]) : null,
    funds: coinsOf(message.funds ?? message.coins),
    unreadable: body === null && raw !== undefined && raw !== null && raw !== "",
  };
}

/** `deposit_contribution` → `Deposit contribution`; `joinCircle` → `Join circle`. */
export function contractActionWords(action: string): string {
  const words = action
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}` : "";
}

/** A swap a call or a memo asks for. */
export interface SwapIntent {
  /** The contract that swaps. */
  readonly contract: string;
  /** What the swap pays out, as a denom on the contract's chain; `null` when unstated. */
  readonly outDenom: string | null;
  readonly venue: "skip" | "osmosis";
}

/** Whether an action name is a swap, whatever contract spells it. */
export function isSwapAction(action: string): boolean {
  return /swap/i.test(action);
}

/** The denom a Skip asset names: `{native:{denom}}` or `{cw20:{address}}`. */
function skipAssetDenom(raw: unknown): string | null {
  const asset = asRecord(raw);
  const native = text(asRecord(asset?.native)?.denom);
  if (native) return native;
  const cw20 = text(asRecord(asset?.cw20)?.address);
  return cw20 ? `cw20:${cw20}` : null;
}

/** The last denom a Skip `user_swap` produces, from its operations. */
function skipSwapOutDenom(userSwap: unknown): string | null {
  const swap = asRecord(userSwap);
  for (const variant of ["swap_exact_asset_in", "swap_exact_asset_out", "smart_swap_exact_asset_in"]) {
    const inner = asRecord(swap?.[variant]);
    const operations = Array.isArray(inner?.operations)
      ? inner.operations
      : Array.isArray(inner?.routes)
        ? (asRecord(inner.routes[0])?.operations as unknown[] | undefined) ?? []
        : [];
    const last = asRecord(operations[operations.length - 1]);
    const out = text(last?.denom_out);
    if (out) return out;
  }
  return null;
}

/**
 * The swap an ExecuteMsg asks `contract` for: Skip's entry point
 * (`swap_and_action`) or Osmosis's crosschain-swaps contract (`osmosis_swap`).
 */
export function swapOfExecuteMsg(contract: string, body: Record<string, unknown> | null): SwapIntent | null {
  if (!body) return null;
  const skip = asRecord(body.swap_and_action);
  if (skip) {
    return {
      contract,
      outDenom: skipAssetDenom(skip.min_asset) ?? skipSwapOutDenom(skip.user_swap),
      venue: "skip",
    };
  }
  const xcs = asRecord(body.osmosis_swap);
  if (xcs) return { contract, outDenom: text(xcs.output_denom) || null, venue: "osmosis" };
  return null;
}

/** How deep a packet-forward memo's `next` is followed: further than any route Swap signs. */
const MAX_FORWARD_DEPTH = 4;

/**
 * The swap an ICS20 memo asks for when the packet arrives, through ibc-hooks
 * directly or after packet-forward hops; `null` for any other memo.
 */
export function swapOfMemo(memo: unknown, depth = 0): SwapIntent | null {
  if (depth > MAX_FORWARD_DEPTH) return null;
  const parsed = typeof memo === "string" ? jsonObjectOf(memo.trim().startsWith("{") ? memo : "") : asRecord(memo);
  if (!parsed) return null;
  const wasm = asRecord(parsed.wasm);
  if (wasm) {
    const swap = swapOfExecuteMsg(text(wasm.contract), asRecord(wasm.msg));
    if (swap) return swap;
  }
  return swapOfMemo(asRecord(parsed.forward)?.next, depth + 1);
}
