import {
  Button,
  Callout,
  PacketTracker,
  Pill,
  ScreenScaffold,
  Skeleton,
  TokenLogo,
  activityAmountClass,
  amountInlineClass,
  cn,
  focusRing,
} from "@zunialab/ui";
import { explorerTxUrl } from "../../../config/interchain";
import type { ChainBalance } from "../../../lib/balances";
import { catalogIconFor, findCatalogEntry } from "../../../lib/chain-catalog";
import { SWAP_ENABLED } from "../../../lib/features";
import {
  activityAmount,
  activityAmountPieces,
  activityTokenIdentity,
  type ActivityAmount,
  type ActivityItem,
  type ActivityKind,
  type TxDetailInfo,
  type TxFeeCoin,
} from "../../../lib/chain-queries";
import { isBech32 } from "../../../lib/format";
import type { PendingTransfer } from "../../../lib/pending-transfers";
import { formatTokenAmount } from "../../../lib/token-amount";
import { identityOf, tokenText, type TokenIdentity } from "../../../lib/token-identity";
import { ActivityBadge } from "../components/ActivityBadge";
import { TokenAvatar, TokenTicker, listingNote, provenanceLabel } from "../components/TokenLabel";
import { useTxDetail } from "../hooks/useChainQuery";
import { usePrefs } from "../state/Prefs";
import { useToast } from "../state/Toasts";
import { IconCopy } from "./icons";
import { usePacketWalk, useRouteTracking } from "./interchain-ui";

function grouped(value: string): string {
  return /^\d+$/.test(value) ? Number(value).toLocaleString() : value;
}

/** `0.005 OSMO`, exact; a fee coin nothing names reads in base units with its short denom. */
function feeLabel(
  coin: TxFeeCoin,
  chainId: string,
  balances: Record<string, ChainBalance>,
): string {
  const identity = activityTokenIdentity({ chainId, denom: coin.denom }, balances) ?? identityOf(chainId, coin.denom);
  return formatTokenAmount(coin.amount, identity, "confirm", { unit: true });
}

function chainNameOf(chainId: string, identity: TokenIdentity): string {
  const name = findCatalogEntry(chainId)?.chainName;
  if (name) return name;
  return chainId === identity.originChainId && identity.originChainName ? identity.originChainName : chainId;
}

/**
 * The trace hop by hop, from the chain holding the coin: `channel-750 →
 * Noble`. A hop whose far chain is unknown (a light-client hop off Cosmos)
 * says so instead of guessing.
 */
function pathText(identity: TokenIdentity): string | null {
  const parts = identity.path ? identity.path.split("/") : [];
  const hops: string[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const next = identity.hopChainIds[at / 2];
    hops.push(`${parts[at + 1]} → ${next ? chainNameOf(next, identity) : "another chain"}`);
  }
  return hops.length > 0 ? hops.join(" → ") : null;
}

/**
 * What the coin is, checkable: its exact denom (one tap to copy), the IBC path
 * it took and how Zunia proved its name. Shown for every coin but a chain's own
 * staking or fee coin, which the chain name already says.
 */
function TokenFacts({
  identity,
  onCopy,
}: {
  identity: TokenIdentity;
  onCopy: (value: string) => void;
}) {
  const path = pathText(identity);
  const proof =
    provenanceLabel(identity) ??
    listingNote(identity) ??
    (identity.provenance === "unknown" ? "Not verified: no registry names this denom" : "Not verified");
  return (
    <div className="rounded-[14px] border border-[var(--z-line)] bg-[var(--z-glass)] px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-fg-muted">Token denom</p>
        <button
          type="button"
          aria-label="Copy token denom"
          onClick={() => onCopy(identity.denom)}
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] text-accent",
            "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
            focusRing,
          )}
        >
          <IconCopy width={11} height={11} />
          Copy
        </button>
      </div>
      <p className="mt-1.5 break-all font-mono text-[12px] leading-[1.55] text-fg">{identity.denom}</p>
      {path ? (
        <p className="mt-2 flex justify-between gap-3 font-mono text-[11px]">
          <span className="shrink-0 text-fg-dim">Path</span>
          <span className="min-w-0 text-right text-fg [overflow-wrap:anywhere]">{path}</span>
        </p>
      ) : null}
      <p className="mt-1.5 flex justify-between gap-3 font-mono text-[11px]">
        <span className="shrink-0 text-fg-dim">Identity</span>
        <span
          className={cn(
            "min-w-0 text-right [overflow-wrap:anywhere]",
            identity.proven ? "text-fg" : "text-[var(--z-warning-fg)]",
          )}
        >
          {proof}
        </span>
      </p>
    </div>
  );
}

/**
 * The amount a transaction moved, at the size of the screen's heading. The
 * figure, the `base units` words and the ticker each wrap as a whole, and a
 * figure wider than the card (raw base units of an 18-decimal token) breaks
 * inside its digits instead of running out of it; the ticker's suffix is
 * never cut.
 *
 * Read in one piece (`+12.34 USDC.n`): the boxes on screen would otherwise
 * be read with a break inside the ticker (`USDC .n`).
 */
export function TxAmount({
  amount,
  family,
  className,
}: {
  amount: ActivityAmount;
  /** The ticker's family (`USDC` of `USDC.n`), where the ticker may give way first. */
  family: string;
  className?: string;
}) {
  const { figure, words, unit } = activityAmountPieces(amount);
  return (
    <p className={cn(amountInlineClass, "text-[26px] leading-tight tracking-[-0.04em]", className)}>
      <span className="sr-only">{amount.text}</span>
      <span aria-hidden="true" className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">{figure}</span>
        {words ? <span className="whitespace-nowrap">{words}</span> : null}
        {unit ? <TokenTicker identity={{ ticker: unit, family }} className="max-w-full" /> : null}
      </span>
    </p>
  );
}

function addressesIn(...texts: string[]): string[] {
  const out: string[] = [];
  for (const text of texts) {
    for (const part of text.split(/[^a-z0-9]+/i)) {
      if (isBech32(part) && !out.includes(part)) out.push(part);
    }
  }
  return out;
}

function CopyBlock({
  label,
  value,
  onCopy,
}: {
  label: string;
  value: string;
  onCopy: (value: string) => void;
}) {
  return (
    <div className="rounded-[14px] border border-[var(--z-line)] bg-[var(--z-glass)] px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-fg-muted">
          {label}
        </p>
        <button
          type="button"
          // Several Copy buttons on one screen: each says what it copies.
          aria-label={`Copy ${label.toLowerCase()}${label === "From" || label === "To" ? " address" : ""}`}
          onClick={() => onCopy(value)}
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] text-accent",
            "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
            focusRing,
          )}
        >
          <IconCopy width={11} height={11} />
          Copy
        </button>
      </div>
      <p className="mt-1.5 break-all font-mono text-[12px] leading-[1.55] text-fg">
        {value}
      </p>
    </div>
  );
}

function KindEyebrow(kind: ActivityKind, title: string): string {
  switch (kind) {
    case "sent":
      return "Sent";
    case "received":
      return "Received";
    case "ibc":
      return title.toLowerCase().includes("receive") ? "IBC receive" : "IBC send";
    case "swap":
      return "Swap";
    case "staking":
      return title.toLowerCase().includes("undelegate")
        ? "Unstake"
        : title.toLowerCase().includes("redelegate")
          ? "Redelegate"
          : "Stake";
    case "claim":
      return "Rewards";
    case "governance":
      return "Governance";
    case "contract":
      return title.startsWith("Receive") ? "Contract payout" : "Contract";
    default:
      return title;
  }
}

function RouteSteps({
  transfer,
  onCopyTxHash,
  onOpenSwap,
}: {
  transfer: PendingTransfer;
  onCopyTxHash: (hash: string) => void;
  /** Absent in a build without swaps (lib/features.ts). */
  onOpenSwap?: () => void;
}) {
  const tracking = useRouteTracking({
    plan: transfer.plan,
    sourceTxHash: transfer.txHash,
    expectedAmount: transfer.amountBaseUnits,
    ...(transfer.swapContract ? { swapContract: transfer.swapContract } : {}),
    ...(transfer.recoveryAddress ? { recoveryAddress: transfer.recoveryAddress } : {}),
  });
  const route = tracking.route;
  return (
    <PacketTracker
      compact
      title="IBC steps"
      hops={route?.hops ?? []}
      sourceChainId={transfer.chainId}
      failure={route?.failure ?? null}
      recoveryReady={Boolean(route?.recovery?.msg)}
      onRecover={onOpenSwap}
      {...(SWAP_ENABLED ? { recoverLabel: "Recover in Swap" } : {})}
      txUrl={explorerTxUrl}
      onCopyTxHash={onCopyTxHash}
      loading={tracking.loading && !route}
      error={tracking.error}
      onRefresh={tracking.refresh}
      lastUpdatedAt={route?.updatedAt ?? null}
    />
  );
}

function PacketSteps({
  detail,
  onCopyTxHash,
}: {
  detail: TxDetailInfo;
  onCopyTxHash: (hash: string) => void;
}) {
  const walk = usePacketWalk({
    chainId: detail.chainId,
    txHash: detail.hash,
    packets: detail.packets,
  });
  return (
    <PacketTracker
      compact
      title="IBC steps"
      hops={walk.walk?.hops ?? []}
      sourceChainId={detail.chainId}
      failure={walk.walk?.failure ?? null}
      txUrl={explorerTxUrl}
      onCopyTxHash={onCopyTxHash}
      loading={walk.loading && !walk.walk}
      error={walk.error}
      onRefresh={walk.refresh}
      lastUpdatedAt={walk.walk?.updatedAt ?? null}
    />
  );
}

export function TxDetailScreen({
  item,
  transfer,
  balances,
  onOpenSwap,
  onBack,
}: {
  item: ActivityItem;
  transfer?: PendingTransfer;
  balances: Record<string, ChainBalance>;
  /** Absent in a build without swaps (lib/features.ts). */
  onOpenSwap?: () => void;
  onBack: () => void;
}) {
  const { settings } = usePrefs();
  const live = settings.liveBalances;
  const chain = findCatalogEntry(item.chainId);
  const toast = useToast();
  const tx = useTxDetail(item.chainId, item.hash, live);
  const detail = tx.detail;
  const explorerUrl = explorerTxUrl(item.chainId, item.hash);
  const linkUrl =
    explorerUrl ??
    (chain?.rest
      ? `${chain.rest.replace(/\/$/, "")}/cosmos/tx/v1beta1/txs/${encodeURIComponent(item.hash)}`
      : null);

  // One identity for the logo, the words and the amount; the amount itself is
  // written with the facts the title was named with, so the two agree.
  const identity = activityTokenIdentity(item, balances);
  const amount = activityAmount(item, "confirm", { balances });
  const amountClass = activityAmountClass(item.kind, item.success, item.amount);

  // The row's own reading of the transaction (describeTx), so a payout someone
  // else signed reads as the payout here too, not as their call.
  const headline = detail?.headline ?? null;
  const primary =
    detail?.messages.find((message) => message.kind === (headline?.kind ?? item.kind)) ??
    detail?.messages[0];
  const from = headline?.from ?? primary?.from ?? item.from;
  const to = headline?.to ?? primary?.to ?? item.to;
  const contract = headline ? headline.contract : primary?.contract;
  const fallbackPeers = addressesIn(
    item.subtitle,
    ...(detail?.messages.map((message) => message.summary) ?? []),
  ).filter((address) => address !== from && address !== to);

  async function copy(value: string, title: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast(title);
    } catch {
      toast(`Could not copy the ${title.toLowerCase().replace(" copied", "")}`, {
        tone: "danger",
      });
    }
  }

  const status = detail
    ? detail.success
      ? "Confirmed"
      : "Failed"
    : transfer || tx.missing
      ? "Pending"
      : item.success
        ? "Confirmed"
        : "Failed";
  const statusTone =
    status === "Failed"
      ? "danger"
      : status === "Pending"
        ? "warning"
        : "success";
  const kind = headline?.kind ?? primary?.kind ?? item.kind;
  const title = headline?.title ?? primary?.title ?? item.title;
  const eyebrow = KindEyebrow(kind, title);
  const extraMessages = (detail?.messages ?? []).filter((message) => message !== primary);

  return (
    <ScreenScaffold
      title={eyebrow}
      onBack={onBack}
      right={
        <ActivityBadge
          kind={kind}
          messageType={headline?.messageType ?? primary?.type ?? item.messageType}
          success={item.success}
        />
      }
      footer={
        <div className="flex gap-2">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => void copy(item.hash, "Hash copied")}
          >
            <IconCopy width={15} height={15} />
            Copy hash
          </Button>
          {linkUrl ? (
            <Button className="flex-1" asChild>
              <a href={linkUrl} target="_blank" rel="noreferrer">
                {explorerUrl ? "View on explorer" : "Raw transaction"}
              </a>
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <section className="rounded-[16px] border border-[var(--z-line)] bg-[var(--z-glass)] px-3.5 py-3.5">
          <div className="flex items-center gap-3">
            {identity ? (
              // The token's own logo, its chain as a badge when it sits away
              // from its origin, and a seal only for a proven identity.
              <TokenAvatar identity={identity} size={40} />
            ) : (
              // No coin moved: the chain the transaction ran on, with no seal,
              // since a seal here would speak for a token.
              <span aria-hidden="true" className="inline-flex shrink-0">
                <TokenLogo
                  src={chain ? catalogIconFor(chain) : undefined}
                  symbol={chain?.chainName || item.chainId}
                  size={40}
                />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-semibold leading-snug tracking-tight text-fg [overflow-wrap:anywhere]">
                {title}
              </span>
              <span className="mt-0.5 block font-mono text-[10px] leading-snug text-fg-dim [overflow-wrap:anywhere]">
                {identity ? tokenText(identity, "row") : (chain?.chainName ?? item.chainId)}
              </span>
            </span>
            <Pill tone={statusTone} className="shrink-0">
              {status}
            </Pill>
          </div>

          {amount ? (
            <TxAmount
              amount={amount}
              family={identity?.ticker === amount.unit ? identity.family : ""}
              className={cn("mt-3", amountClass)}
            />
          ) : (
            // "on addr_safro1…": the contract or address is one long word.
            <p className="mt-3 text-[14px] font-medium text-fg [overflow-wrap:anywhere]">{item.subtitle}</p>
          )}

          {kind === "governance" && (primary?.proposalId || primary?.vote) ? (
            <p className="mt-2 font-mono text-[11px] text-fg-muted">
              {primary.proposalId ? `Proposal #${primary.proposalId}` : null}
              {primary.proposalId && primary.vote ? " · " : null}
              {primary.vote ? `Vote ${primary.vote}` : null}
            </p>
          ) : null}
          {kind === "ibc" && primary?.channel ? (
            <p className="mt-2 font-mono text-[11px] text-fg-muted">
              Channel {primary.channel}
            </p>
          ) : null}
          {contract ? (
            <p className="mt-2 font-mono text-[11px] text-fg-muted">
              {contract === from ? "Paid by a contract" : "Contract call"}
            </p>
          ) : null}
          {detail?.timestamp || item.timestamp ? (
            <p className="mt-2 font-mono text-[10px] text-fg-dim">
              {new Date(detail?.timestamp || item.timestamp).toLocaleString()}
            </p>
          ) : null}
        </section>

        {from ? (
          <CopyBlock
            label={
              kind === "staking" || kind === "claim"
                ? "Validator"
                : contract && from === contract
                  ? "Contract"
                  : "From"
            }
            value={from}
            onCopy={(value) => void copy(value, "Address copied")}
          />
        ) : null}
        {to && to !== from ? (
          <CopyBlock
            label={
              kind === "staking"
                ? from
                  ? "To validator"
                  : "Validator"
                : contract && to === contract
                  ? "Contract"
                  : "To"
            }
            value={to}
            onCopy={(value) => void copy(value, "Address copied")}
          />
        ) : null}
        {fallbackPeers.map((address) => (
          <CopyBlock
            key={address}
            label="Address"
            value={address}
            onCopy={(value) => void copy(value, "Address copied")}
          />
        ))}

        <CopyBlock
          label="Hash"
          value={item.hash}
          onCopy={(value) => void copy(value, "Hash copied")}
        />

        {identity && identity.kind !== "native" ? (
          <TokenFacts identity={identity} onCopy={(value) => void copy(value, "Denom copied")} />
        ) : null}

        {detail ? (
          <div className="rounded-[14px] border border-[var(--z-line)] px-3.5 py-3">
            {detail.height ? (
              <p className="flex justify-between gap-3 font-mono text-[11px]">
                <span className="text-fg-dim">Block</span>
                <span className="text-fg">{grouped(detail.height)}</span>
              </p>
            ) : null}
            {detail.fee.length > 0 ? (
              <p className="mt-1.5 flex justify-between gap-3 font-mono text-[11px]">
                <span className="text-fg-dim">Fee</span>
                <span className="text-right text-fg">
                  {detail.fee.map((coin) => feeLabel(coin, detail.chainId, balances)).join(" + ")}
                </span>
              </p>
            ) : null}
            {detail.gasUsed ? (
              <p className="mt-1.5 flex justify-between gap-3 font-mono text-[11px]">
                <span className="text-fg-dim">Gas</span>
                <span className="text-fg">
                  {detail.gasWanted
                    ? `${grouped(detail.gasUsed)} of ${grouped(detail.gasWanted)}`
                    : grouped(detail.gasUsed)}
                </span>
              </p>
            ) : null}
            {detail.memo ? (
              // Whole: a memo can name the token or carry a reference the
              // user is checking, and this is the screen for the details.
              <p className="mt-1.5 flex justify-between gap-3 font-mono text-[11px]">
                <span className="shrink-0 text-fg-dim">Memo</span>
                <span className="min-w-0 text-right text-fg [overflow-wrap:anywhere]">{detail.memo}</span>
              </p>
            ) : null}
            {extraMessages.length > 0 ? (
              <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--z-line)] pt-2">
                {extraMessages.map((message, index) => (
                  <li key={`${message.type}:${index}`} className="font-mono text-[10.5px] [overflow-wrap:anywhere]">
                    <span className="text-fg-dim">{message.type}</span>
                    <span className="mt-0.5 block text-fg">{message.summary}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {!live ? (
          <Callout tone="info" title="On-chain reads are off">
            Turn on live balances in Preferences to load the fee, every message,
            and the IBC steps.
          </Callout>
        ) : tx.loading && !detail ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <span className="sr-only">Loading the transaction</span>
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        ) : tx.error && !detail ? (
          <Callout tone="warning" title="Could not load the details">
            <p>{tx.error}</p>
            <Button variant="secondary" size="sm" className="mt-2" onClick={tx.reload}>
              Try again
            </Button>
          </Callout>
        ) : tx.missing ? (
          <Callout tone="neutral" title="Not on this node yet">
            <p>
              {tx.retrying
                ? "The node has not indexed this transaction yet. Zunia checks again every few seconds."
                : "The node still does not have this transaction. Public nodes prune old ones, so it may only be on a block explorer."}
            </p>
            {tx.retrying ? null : (
              <Button variant="secondary" size="sm" className="mt-2" onClick={tx.reload}>
                Check again
              </Button>
            )}
          </Callout>
        ) : null}

        {detail?.error ? (
          <Callout tone="danger" title="Why the chain refused it">
            <span className="break-words font-mono text-[10.5px]">{detail.error}</span>
          </Callout>
        ) : null}

        {transfer ? (
          <RouteSteps
            transfer={transfer}
            onCopyTxHash={(hash) => void copy(hash, "Hash copied")}
            onOpenSwap={onOpenSwap}
          />
        ) : detail && detail.packets.length > 0 ? (
          <PacketSteps detail={detail} onCopyTxHash={(hash) => void copy(hash, "Hash copied")} />
        ) : null}
      </div>
    </ScreenScaffold>
  );
}
