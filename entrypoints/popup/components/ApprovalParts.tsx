/**
 * The parts of a dApp's approval prompt (screens/ApproveScreen.tsx) that
 * decide how much shows at once:
 *
 * - each warning on one line ({@link WarningLines}), opening to its full
 *   sentence, with the others counted beside it;
 * - for a signature, one card with what it does: the action, who it pays,
 *   the account and the fee ({@link SignTxBody});
 * - everything else (full addresses, the coins' issuers, message types, the
 *   memo, the gas, the fee speed, the raw transaction) one click away, closed.
 *
 * Presentational only. The words come from the worker (lib/signing.ts,
 * lib/origin-risk.ts) and are shown as they are: none is reworded, and no
 * warning is dropped, only folded.
 */

import type { ReactNode } from "react";
import { KeyValueRow, Segmented, cn, focusRing, truncateAddress } from "@zunialab/ui";

import type { FeeChoice, FeeTier } from "../../../lib/fee-tiers";
import type { SignSafetySummary } from "../../../lib/signing";
import { IconChevronDown, IconWarning } from "../screens/icons";
import { RawTxDisclosure, ReviewDisclosure } from "./TxReview";

export type FeePick = FeeTier | "site";

export const FEE_OPTIONS: { value: FeePick; label: string }[] = [
  { value: "site", label: "Site" },
  { value: "low", label: "Low" },
  { value: "average", label: "Medium" },
  { value: "high", label: "High" },
];

export const FEE_HINT: Record<FeePick, string> = {
  site: "The fee this site set.",
  low: "Cheapest. A busy network can refuse it.",
  average: "The network's usual price.",
  high: "Pays extra to get through a busy network.",
};

/** The closed `<summary>` of every fold here: no marker, the kit's focus ring. */
const SUMMARY = cn("cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden", focusRing);

/**
 * A request's warnings, one line each. Closed, the first warning fills one row
 * and is cut off at its end, the rest are counted beside it ("+2 more"). A
 * click opens every warning in full, each on its own lines. The summary also
 * holds the full text of every warning, for screen readers and as its tooltip,
 * so folding never hides one.
 */
export function WarningLines({ warnings, className }: { warnings: readonly string[]; className?: string }) {
  if (warnings.length === 0) return null;
  const [first, ...rest] = warnings;
  return (
    <div role="status" className={cn("min-w-0 text-left", className)}>
      <details className="group/warn min-w-0 rounded-[11px] bg-[var(--z-warning-fill)] text-[var(--z-warning-fg)]">
        <summary
          title={warnings.join("\n")}
          className={cn(SUMMARY, "flex min-w-0 items-center gap-2 rounded-[11px] px-2.5 py-[7px] text-[11px] leading-snug")}
        >
          <IconWarning width={13} height={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate group-open/warn:whitespace-normal group-open/warn:[overflow-wrap:anywhere]">
            {first}
          </span>
          {rest.length > 0 ? (
            <span
              aria-hidden
              className="shrink-0 rounded-full border border-[var(--z-warning-line)] px-1.5 py-px font-mono text-[9px] uppercase tracking-[0.06em] group-open/warn:hidden"
            >
              +{rest.length} more
            </span>
          ) : null}
          <IconChevronDown
            width={12}
            height={12}
            className="shrink-0 opacity-70 transition-transform duration-[var(--z-duration-base)] group-open/warn:rotate-180"
          />
          {rest.length > 0 ? <span className="sr-only">{rest.join(" ")}</span> : null}
        </summary>
        {rest.length > 0 ? (
          <ul aria-hidden className="m-0 flex list-none flex-col gap-1.5 px-2.5 pb-2 pt-0.5 text-[11px] leading-snug">
            {rest.map((warning) => (
              <li key={warning} className="flex min-w-0 items-start gap-2">
                <IconWarning width={13} height={13} className="mt-px shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{warning}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </details>
    </div>
  );
}

/**
 * The coins a message moves in words, under its raw summary and never in its
 * place: `= 12.34 USDC.n · Noble → on Osmosis · verified by channel`. The
 * worker writes these only for proven identities (lib/signing.ts), so an
 * unnamed or look-alike token shows its raw amount and denom alone.
 */
export function ResolvedLines({ lines, className }: { lines: readonly string[] | undefined; className?: string }) {
  if (!lines || lines.length === 0) return null;
  return (
    <>
      {lines.map((line, index) => (
        <span key={`${index}:${line}`} className={cn("block leading-snug text-fg-muted", className)} title={line}>
          {line}
        </span>
      ))}
    </>
  );
}

/**
 * One message of a request, cut to one line. Opening it shows the line in
 * full, the coins it moves and its type. A message Zunia cannot read keeps
 * its danger tint, open or closed.
 */
export function MessageLine({
  message,
  resolved,
  index = null,
}: {
  message: SignSafetySummary["messages"][number];
  resolved?: readonly string[];
  /** The message's place in the request, drawn when there is more than one. */
  index?: number | null;
}) {
  return (
    <li
      className={cn(
        "min-w-0 rounded-[12px] border",
        message.unknown
          ? "border-[var(--z-danger-line)] bg-[var(--z-danger-fill)]"
          : "border-[var(--z-line)] bg-[var(--z-glass)]",
      )}
    >
      <details className="group/msg min-w-0">
        <summary title={message.summary} className={cn(SUMMARY, "flex min-w-0 items-center gap-2.5 rounded-[12px] px-3 py-2.5")}>
          {index !== null ? (
            <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full border border-[var(--z-line)] font-mono text-[9px] text-fg-dim">
              {index + 1}
            </span>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-[12.5px] leading-snug text-fg group-open/msg:whitespace-normal group-open/msg:[overflow-wrap:anywhere]">
            {message.summary}
          </span>
          <IconChevronDown
            width={13}
            height={13}
            className="shrink-0 text-fg-dim transition-transform duration-[var(--z-duration-base)] group-open/msg:rotate-180"
          />
        </summary>
        <div className="flex min-w-0 flex-col gap-1 px-3 pb-2.5">
          <ResolvedLines lines={resolved} className="text-[11.5px] [overflow-wrap:anywhere]" />
          {message.type ? (
            <span className="block font-mono text-[10px] text-fg-dim [overflow-wrap:anywhere]">{message.type}</span>
          ) : null}
        </div>
      </details>
    </li>
  );
}

/** How a row reads: `card` in the signature card, `plain` as the kit's key-value row. */
type RowLook = "card" | "plain";

const ROW_LOOK: Record<RowLook, { row: string; label: string; value: string }> = {
  card: {
    row: "items-baseline gap-3",
    label: "shrink-0 text-[12px] text-fg-dim",
    value: "min-w-0 text-right text-[12.5px] text-fg [overflow-wrap:anywhere]",
  },
  plain: {
    row: "items-baseline gap-3 font-mono text-[length:var(--z-type-meta)]",
    label: "shrink-0 text-fg-muted",
    value: "min-w-0 text-right tabular-nums text-fg [overflow-wrap:anywhere]",
  },
};

/** One fact of the signature card: what it is on the left, the value on the right. */
export function CardRow({ label, children }: { label: string; children: ReactNode }) {
  const look = ROW_LOOK.card;
  return (
    <div className={cn("flex min-w-0 justify-between", look.row)}>
      <span className={look.label}>{label}</span>
      <span className={look.value}>{children}</span>
    </div>
  );
}

/**
 * The fee as one row. When the fee can be changed, the row also opens the
 * speed picker under it, with the speed in use named beside the amount, so
 * the choice is one click away instead of on screen for every request.
 */
export function FeeRow({
  label,
  value,
  feeChoice,
  feePick,
  onFeePick,
  look = "card",
}: {
  label: string;
  value: string;
  feeChoice: FeeChoice | null;
  feePick: FeePick;
  onFeePick: (pick: FeePick) => void;
  look?: RowLook;
}) {
  const style = ROW_LOOK[look];
  if (!feeChoice) {
    return look === "plain" ? (
      <KeyValueRow label={label} value={value} />
    ) : (
      <CardRow label={label}>{value}</CardRow>
    );
  }
  const pickLabel = FEE_OPTIONS.find((option) => option.value === feePick)?.label ?? "";
  return (
    <details className="group/fee min-w-0">
      <summary className={cn(SUMMARY, "flex min-w-0 justify-between rounded-[6px]", style.row)}>
        <span className={style.label}>{label}</span>
        <span className="flex min-w-0 items-baseline justify-end gap-1.5">
          <span className={style.value}>{value}</span>
          <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.08em] text-fg-dim">{pickLabel}</span>
          <IconChevronDown
            width={12}
            height={12}
            aria-hidden
            className="shrink-0 self-center text-fg-dim transition-transform duration-[var(--z-duration-base)] group-open/fee:rotate-180"
          />
        </span>
      </summary>
      <div className="mt-2 flex flex-col gap-1.5">
        <Segmented<FeePick> size="sm" className="w-full" options={FEE_OPTIONS} value={feePick} onChange={onFeePick} />
        <p className="text-[10.5px] leading-snug text-fg-dim">{FEE_HINT[feePick]}</p>
      </div>
    </details>
  );
}

/** "Send 1 uosmo to osmo1..." splits so the address can be shortened in the card and shown whole in the details. */
export function splitRecipient(summary: string): { lead: string; address?: string } {
  const at = summary.lastIndexOf(" to ");
  if (at < 0) return { lead: summary };
  const address = summary.slice(at + 4);
  if (!/^[a-z0-9]{20,}$/.test(address)) return { lead: summary };
  return { lead: summary.slice(0, at), address };
}

/**
 * A decoded signature. At once: the action and the coins it moves, the
 * warnings on one line each, then one card with who it pays, the account and
 * the fee. One click away, closed: the full addresses, the coins' issuers, the
 * message type, the memo, the gas and the raw transaction.
 */
export function SignTxBody({
  messages,
  resolved,
  accountName,
  signer,
  fees,
  feeChoice,
  feePick,
  onFeePick,
  memo,
  json,
  local,
  warnings,
}: {
  messages: SignSafetySummary["messages"];
  /** Same order as `messages`; see {@link ResolvedLines}. */
  resolved: SignSafetySummary["resolved"];
  accountName: string;
  /** The full address that signs; the card shortens it, the details show it whole. */
  signer: string;
  fees: Array<{ label: string; value: string }>;
  feeChoice: FeeChoice | null;
  feePick: FeePick;
  onFeePick: (pick: FeePick) => void;
  memo?: string;
  json: string | null;
  local: boolean;
  warnings: string[];
}) {
  const single = messages.length === 1 ? messages[0] : null;
  const split = single && !single.unknown ? splitRecipient(single.summary) : null;
  const fee = fees.find((row) => row.label === "Fee") ?? null;
  const otherFees = fees.filter((row) => row !== fee);
  const hint = [
    split?.address || signer ? "addresses" : null,
    memo ? "memo" : null,
    otherFees.length > 0 ? otherFees.map((row) => row.label.toLowerCase()).join(", ") : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="flex flex-col gap-3 pt-4">
      {split ? (
        <div className="min-w-0">
          <h1 className="text-[20px] font-medium leading-tight tracking-[-0.03em] text-fg [overflow-wrap:anywhere]">
            {split.lead}
          </h1>
          <ResolvedLines lines={resolved?.[0]} className="mt-1 truncate text-[12px]" />
        </div>
      ) : (
        <>
          <h1 className="text-[18px] font-medium leading-tight tracking-[-0.03em] text-fg">
            {messages.length > 0
              ? `Approve ${messages.length} message${messages.length === 1 ? "" : "s"}`
              : "Sign transaction"}
          </h1>
          {messages.length > 0 ? (
            <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
              {messages.map((message, i) => (
                <MessageLine
                  key={`${message.type}-${i}`}
                  message={message}
                  resolved={resolved?.[i]}
                  index={messages.length > 1 ? i : null}
                />
              ))}
            </ol>
          ) : null}
        </>
      )}

      <WarningLines warnings={warnings} />

      <div className="flex flex-col gap-2.5 rounded-[14px] border border-[var(--z-line)] bg-[var(--z-glass)] px-3.5 py-3 [&>*+*]:border-t [&>*+*]:border-[var(--z-line)] [&>*+*]:pt-2.5">
        {split?.address ? (
          <CardRow label="To">
            <span className="font-mono text-[11.5px]" title={split.address}>
              {truncateAddress(split.address, 12, 8)}
            </span>
          </CardRow>
        ) : null}
        <CardRow label="Account">
          <span className="font-medium">{accountName}</span>
          {signer ? (
            <span className="font-mono text-[11px] text-fg-muted" title={signer}>
              {" "}
              · {truncateAddress(signer, 8, 6)}
            </span>
          ) : null}
        </CardRow>
        {fee ? (
          <FeeRow label={fee.label} value={fee.value} feeChoice={feeChoice} feePick={feePick} onFeePick={onFeePick} />
        ) : null}
      </div>

      {local ? <p className="text-[11.5px] text-fg-dim">Running on this computer.</p> : null}

      <ReviewDisclosure title="Details" hint={hint || null}>
        {split?.address ? <KeyValueRow label="To" value={split.address} /> : null}
        {signer ? <KeyValueRow label="Signs with" value={signer} /> : null}
        {split && resolved?.[0]?.length ? (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono text-[length:var(--z-type-meta)] text-fg-muted">Coins</span>
            <ResolvedLines lines={resolved[0]} className="text-[11.5px] [overflow-wrap:anywhere]" />
          </div>
        ) : null}
        {split && single?.type ? <KeyValueRow label="Type" value={single.type} /> : null}
        {memo ? <KeyValueRow label="Memo" value={memo} /> : null}
        {otherFees.map((row) => (
          <KeyValueRow key={row.label} label={row.label} value={row.value} />
        ))}
        <p className="text-[11.5px] leading-snug text-fg-muted">The site submits this signature to the network.</p>
      </ReviewDisclosure>
      {json ? <RawTxDisclosure json={json} /> : null}
    </div>
  );
}
