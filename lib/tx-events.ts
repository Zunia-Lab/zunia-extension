/**
 * What a transaction did, as the chain recorded it: the coins its `transfer`
 * events moved and the contracts its `wasm` events name.
 *
 * Messages say what the signer asked for; events say what happened. The
 * history needs both: a contract paying the user, a reward claim, a swap's
 * output arriving through ibc-hooks are only visible in the events, because
 * no message names the user as the recipient.
 *
 * Nodes write events three ways, and all three are read:
 * - SDK ≤ 0.47: `logs[i].events`, grouped by message. On ≤ 0.46 one
 *   `transfer` event per message repeats `recipient`/`sender`/`amount` once
 *   per movement, so the entries are read in order, not by key.
 * - SDK 0.50+: `logs` is empty and the flat `events` carry a `msg_index`
 *   attribute on every message event; fee events carry none.
 * - Some older nodes base64-encode the flat events' keys and values.
 *
 * `logs` wins when it has events, so a node that fills both is not counted
 * twice. The `@zunialab/interchain` decoder keeps the first value of each key,
 * which is right for packets and loses all but one movement of a merged
 * transfer event, hence this reader.
 */

import { decodeBase64Utf8 } from "@zunialab/interchain";

/** One coin amount in base units. */
export interface TxCoin {
  readonly denom: string;
  readonly amount: string;
}

/** One movement the bank recorded: an entry of a `transfer` event. */
export interface TxTransfer {
  readonly sender: string;
  readonly recipient: string;
  readonly coins: readonly TxCoin[];
  /** The message that caused it, when the node says; `null` for the fee. */
  readonly msgIndex: number | null;
}

interface TxEvent {
  readonly type: string;
  readonly attributes: ReadonlyArray<readonly [string, string]>;
  readonly msgIndex: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/** A key the way nodes spell event attributes: `recipient`, `_contract_address`, `msg_index`. */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
/** Strict base64 of at least one byte. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$/;

function decodedKey(raw: string): string | null {
  if (!BASE64.test(raw)) return null;
  try {
    const key = decodeBase64Utf8(raw);
    return PLAIN_KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * An event's attributes in order. When every key decodes from base64 to a
 * plain name, the node encoded them, and the values are decoded too; a plain
 * `recipient` is never base64 of a name, so a node that did not encode is
 * read as is.
 */
function attributesOf(raw: unknown): Array<readonly [string, string]> {
  const rows = (Array.isArray(raw) ? raw : []).map(asRecord).filter((row) => row !== null);
  const keys = rows.map((row) => text(row.key));
  const decoded = keys.map(decodedKey);
  const encoded = rows.length > 0 && decoded.every((key) => key !== null);
  return rows.map((row, index) => {
    if (!encoded) return [keys[index] ?? "", text(row.value)] as const;
    const value = text(row.value);
    let plain = value;
    if (value !== "") {
      try {
        plain = decodeBase64Utf8(value);
      } catch {
        plain = value;
      }
    }
    return [decoded[index] ?? "", plain] as const;
  });
}

function msgIndexOf(attributes: ReadonlyArray<readonly [string, string]>): number | null {
  const raw = attributes.find(([key]) => key === "msg_index")?.[1] ?? "";
  return /^\d{1,4}$/.test(raw) ? Number(raw) : null;
}

/** The transaction response inside a `/txs/{hash}` envelope, or a bare search row. */
function responseOf(body: unknown): Record<string, unknown> | null {
  const root = asRecord(body);
  return asRecord(root?.tx_response) ?? root;
}

function eventsOf(body: unknown): TxEvent[] {
  const response = responseOf(body);
  if (!response) return [];
  const fromLogs: TxEvent[] = [];
  const logs = Array.isArray(response.logs) ? response.logs : [];
  logs.forEach((raw, position) => {
    const log = asRecord(raw);
    const index = typeof log?.msg_index === "number" ? log.msg_index : position;
    for (const event of Array.isArray(log?.events) ? log.events : []) {
      const row = asRecord(event);
      const type = text(row?.type);
      if (type) fromLogs.push({ type, attributes: attributesOf(row?.attributes), msgIndex: index });
    }
  });
  if (fromLogs.length > 0) return fromLogs;
  const flat: TxEvent[] = [];
  for (const event of Array.isArray(response.events) ? response.events : []) {
    const row = asRecord(event);
    const rawType = text(row?.type);
    if (!rawType) continue;
    const attributes = attributesOf(row?.attributes);
    flat.push({ type: decodedKey(rawType) ?? rawType, attributes, msgIndex: msgIndexOf(attributes) });
  }
  return flat;
}

/** A denom as banks write them after an amount: `uatom`, `ibc/27…`, `factory/osmo1…/x`, `cw20:…`. */
const COIN = /^(\d{1,78})([A-Za-z][A-Za-z0-9/:._-]{1,127})$/;

/** `"5uatom,7ibc/27…"`, the way a `transfer` event and Injective's compat funds write coins. */
export function parseCoins(raw: string): TxCoin[] {
  const coins: TxCoin[] = [];
  for (const part of raw.split(",")) {
    const match = COIN.exec(part.trim());
    if (match?.[1] && match[2] && match[1] !== "0") coins.push({ amount: match[1], denom: match[2] });
  }
  return coins;
}

/**
 * Every coin movement in the transaction, in the order the chain recorded
 * them. Entries are read in sequence, so a merged event's repeated triples
 * each become one movement.
 */
export function readTxTransfers(body: unknown): TxTransfer[] {
  const transfers: TxTransfer[] = [];
  for (const event of eventsOf(body)) {
    if (event.type !== "transfer") continue;
    let current: { sender?: string; recipient?: string; amount?: string } = {};
    const flush = () => {
      if (current.recipient && current.amount) {
        const coins = parseCoins(current.amount);
        if (coins.length > 0) {
          transfers.push({
            sender: current.sender ?? "",
            recipient: current.recipient,
            coins,
            msgIndex: event.msgIndex,
          });
        }
      }
      current = {};
    };
    for (const [key, value] of event.attributes) {
      if (key !== "sender" && key !== "recipient" && key !== "amount") continue;
      if (current[key] !== undefined) flush();
      current[key] = value;
      if (current.sender !== undefined && current.recipient !== undefined && current.amount !== undefined) flush();
    }
    flush();
  }
  return transfers;
}

/** Event types that name the contract they ran in `_contract_address`. */
function namesContract(type: string): boolean {
  return (
    type === "wasm" ||
    type === "execute" ||
    type === "instantiate" ||
    type === "migrate" ||
    type === "reply" ||
    type.startsWith("wasm-")
  );
}

/**
 * The contracts the transaction ran, as its events name them, so a coin one
 * of them sent can be told from a coin a person or a module sent.
 */
export function contractAddressesOf(body: unknown): Set<string> {
  const contracts = new Set<string>();
  for (const event of eventsOf(body)) {
    if (!namesContract(event.type)) continue;
    for (const [key, value] of event.attributes) {
      if ((key === "_contract_address" || key === "contract_address") && value) contracts.add(value);
    }
  }
  return contracts;
}

/**
 * The coins `address` received, summed per denom in first-seen order. A coin
 * the address sent to itself is not income. `from` narrows the senders;
 * `msgIndex` narrows to one message when the node says which message moved
 * each coin, and is ignored when it does not.
 */
export function incomingCoins(
  transfers: readonly TxTransfer[],
  address: string,
  options: { from?: (sender: string) => boolean; msgIndex?: number } = {},
): Array<TxCoin & { sender: string }> {
  const scoped =
    options.msgIndex !== undefined && transfers.some((transfer) => transfer.msgIndex !== null)
      ? transfers.filter((transfer) => transfer.msgIndex === options.msgIndex)
      : transfers;
  const totals = new Map<string, { amount: bigint; sender: string }>();
  for (const transfer of scoped) {
    if (transfer.recipient !== address || transfer.sender === address) continue;
    if (options.from && !options.from(transfer.sender)) continue;
    for (const coin of transfer.coins) {
      const prior = totals.get(coin.denom);
      totals.set(coin.denom, {
        amount: (prior?.amount ?? 0n) + BigInt(coin.amount),
        sender: prior?.sender ?? transfer.sender,
      });
    }
  }
  return [...totals].map(([denom, { amount, sender }]) => ({ denom, amount: amount.toString(), sender }));
}
