import { useId, useMemo, useState, type ReactNode } from "react";
import {
  Callout,
  EmptyState,
  Pill,
  ScreenScaffold,
  Spinner,
  TokenLogo,
  amountInlineClass,
  cn,
  focusRing,
} from "@zunialab/ui";
import type { ChainBalance } from "../../../lib/balances";
import { chainTicker, feeTicker, findCatalogEntry } from "../../../lib/chain-catalog";
import type { ActivityItem } from "../../../lib/chain-queries";
import { SWAP_ENABLED } from "../../../lib/features";
import { groupedSubtitle, homeAssets, listAmount, type HomeAsset } from "../../../lib/home-assets";
import type { PriceMap, SpotPrice } from "../../../lib/prices";
import { toWholeCoins } from "../../../lib/portfolio";
import {
  NO_VALUE,
  formatFiat,
  formatFiatPrice,
  relativeTime,
  shortAddress,
  shortAddressesIn,
  shortDenom,
} from "../../../lib/format";
import { formatTokenAmount } from "../../../lib/token-amount";
import { isUserAddedChain, type TokenIdentity } from "../../../lib/token-identity";
import type { ChainAccountView } from "../hooks/useChainAccounts";
import { useActivity } from "../hooks/useChainQuery";
import { usePrefs } from "../state/Prefs";
import { useToast } from "../state/Toasts";
import type { PopupRoute } from "../routes";
import {
  IconActivity,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconNft,
  IconQr,
  IconReceive,
  IconSend,
  IconStake,
  IconSwap,
  IconTrendDown,
  IconTrendUp,
} from "./icons";
import { nftChainSupport } from "../../../lib/nft";
import { ActivityBadge } from "../components/ActivityBadge";
import { ListSkeleton } from "../components/ListSkeleton";
import { TokenAvatar, TokenTicker, listingNote, provenanceLabel } from "../components/TokenLabel";
import { ActivityAmountText, assetRowLabel, useHeldIdentify } from "./HomeScreen";

/** How many transactions the page shows before "See all". */
const RECENT_ROWS = 5;

function Action({
  label,
  icon,
  primary,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  primary?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-1.5 rounded-[13px] py-2.5",
        "transition-[background-color,border-color,filter,transform] duration-[var(--z-duration-fast)] ease-[var(--z-ease)]",
        primary
          ? "bg-[image:var(--z-button-gradient)] text-[var(--z-button-fg)] shadow-[0_10px_22px_rgba(154,16,22,0.34)] hover:brightness-110 active:scale-[0.98] active:brightness-95"
          : "border border-[var(--z-line)] bg-[var(--z-glass)] text-fg hover:border-[var(--z-line-strong)] hover:bg-[var(--z-state-hover)] active:scale-[0.98] active:bg-[var(--z-state-press)]",
        focusRing,
      )}
    >
      {icon}
      <span className="text-[10.5px] font-medium leading-none">{label}</span>
    </button>
  );
}

/** A labelled block of the page: a heading, an optional link, then its rows. */
function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-[16px] border border-[var(--z-line)] bg-[var(--z-glass)] px-3.5 pb-1.5 pt-3">
      <div className="mb-1 flex min-h-[20px] items-center justify-between gap-2">
        <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] text-fg">
          {title}
          {count !== undefined ? (
            <span className="ml-1.5 font-mono text-[10px] font-medium text-fg-dim">{count}</span>
          ) : null}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function SectionLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "-mr-1.5 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-accent",
        "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
        focusRing,
      )}
    >
      {label}
      <IconChevronRight width={11} height={11} aria-hidden="true" />
    </button>
  );
}

/** `channel-750 → Noble`, one hop at a time; a hop nothing names reads `unknown chain`. */
function pathText(identity: TokenIdentity): string | null {
  const parts = identity.path.split("/");
  if (!identity.path || parts.length % 2 !== 0) return null;
  const hops: string[] = [];
  for (let hop = 0; hop < parts.length / 2; hop += 1) {
    const next = identity.hopChainIds[hop];
    const name = next ? (findCatalogEntry(next)?.chainName ?? next) : "unknown chain";
    hops.push(`${parts[hop * 2 + 1]} → ${name}`);
  }
  return hops.join(" · ");
}

/** The chain that issued the token, or `Unknown` when nothing proves it. */
function issuerText(identity: TokenIdentity): string {
  if (!identity.originChainId) return "Unknown";
  return identity.originChainName ?? identity.originChainId;
}

/**
 * The facts behind a row's name, for whoever wants to check them: the exact
 * denom (copyable), the IBC path hop by hop, the issuer and the denom there,
 * and how the identity was proven, or that it was not.
 */
function TokenDetails({
  id,
  identity,
  onCopy,
}: {
  id: string;
  identity: TokenIdentity;
  onCopy: (denom: string) => void;
}) {
  const path = pathText(identity);
  const proof = provenanceLabel(identity) ?? listingNote(identity);
  const row = "flex min-w-0 items-baseline justify-between gap-3";
  const label = "shrink-0 text-fg-muted";
  const value = "min-w-0 text-right text-fg [overflow-wrap:anywhere]";
  return (
    <div
      id={id}
      className="mb-2 ml-10 flex flex-col gap-1.5 rounded-[10px] bg-[var(--z-glass-2)] px-2.5 py-2 font-mono text-[10px] leading-snug"
    >
      <div className={row}>
        <span className={label}>Denom</span>
        <span className="flex min-w-0 items-baseline justify-end gap-1.5">
          <span className={value}>{identity.denom}</span>
          <button
            type="button"
            onClick={() => onCopy(identity.denom)}
            aria-label={`Copy the denom of ${identity.ticker}`}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-accent",
              "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
              focusRing,
            )}
          >
            <IconCopy width={10} height={10} />
            Copy
          </button>
        </span>
      </div>
      {path ? (
        <div className={row}>
          <span className={label}>Path</span>
          <span className={value}>{path}</span>
        </div>
      ) : null}
      <div className={row}>
        <span className={label}>Issued on</span>
        <span className={value}>{issuerText(identity)}</span>
      </div>
      {identity.originDenom && identity.originDenom !== identity.denom ? (
        <div className={row}>
          <span className={label}>Origin denom</span>
          <span className={value} title={identity.originDenom}>
            {shortDenom(identity.originDenom)}
          </span>
        </div>
      ) : null}
      <p className={cn("text-right", proof ? "text-fg" : "text-[var(--z-warning)]")}>
        {proof ??
          (identity.originChainId
            ? "Not verified: no registry or checked IBC path names this token."
            : "Not verified: nothing proves where this token comes from.")}
      </p>
    </div>
  );
}

/**
 * A token held on this chain, drawn from its identity: its own logo (never
 * the chain's), the seal only when the identity is proven, what the token is,
 * and what it is worth when a trusted price applies. The page names the
 * chain, so there is no "on <chain>". The row opens the facts behind its name.
 */
function TokenRow({
  asset,
  hidden,
  currency,
  onCopy,
}: {
  asset: HomeAsset;
  hidden: boolean;
  currency: string;
  onCopy: (denom: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const identity = asset.identity;
  const subtitle = groupedSubtitle(identity);
  const { figure, words } = listAmount(asset.token.amount, identity, hidden);
  const value = !hidden && asset.fiatValue !== null ? formatFiat(asset.fiatValue, currency) : null;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        aria-label={assetRowLabel(identity, { figure, words }, null, hidden)}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "-mx-1.5 flex w-[calc(100%+12px)] items-center gap-3 rounded-[10px] px-1.5 py-2 text-left",
          "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
          focusRing,
        )}
      >
        <TokenAvatar identity={identity} size={30} locationBadge="never" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <TokenTicker identity={identity} className="min-w-0 text-[12.5px] font-medium text-fg" />
            <span className="shrink-0 rounded-[5px] border border-[var(--z-line)] px-1 py-px font-mono text-[8.5px] uppercase tracking-[0.08em] text-fg-dim">
              {asset.kindLabel}
            </span>
          </span>
          {subtitle ? (
            // Two lines before a cut: an unknown token's short denom is the
            // one thing that tells it apart, so its tail stays in view.
            <span
              className="mt-[2px] line-clamp-2 text-[10.5px] text-fg-muted [overflow-wrap:anywhere]"
              title={subtitle}
            >
              {subtitle}
            </span>
          ) : null}
        </span>
        <span className={cn("shrink-0 text-right", words === null ? "max-w-[46%]" : "max-w-[34%]")}>
          <span
            className={
              words === null
                ? cn(amountInlineClass, "block truncate")
                : "block font-mono text-[11px] font-semibold leading-tight tabular-nums text-fg [overflow-wrap:anywhere]"
            }
          >
            {figure}
          </span>
          {words !== null ? (
            <span className="mt-0.5 block font-mono text-[9.5px] text-fg-muted">{words}</span>
          ) : value ? (
            <span className="mt-0.5 block font-mono text-[10px] tabular-nums text-fg-muted">{value}</span>
          ) : null}
        </span>
        <IconChevronDown
          width={10}
          height={10}
          aria-hidden="true"
          className={cn(
            "shrink-0 text-fg-dim transition-transform duration-[var(--z-duration-base)]",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? <TokenDetails id={detailsId} identity={identity} onCopy={onCopy} /> : null}
    </li>
  );
}

/** One part of the chain's own coin, as the balance card lists it. */
interface CoinPart {
  readonly key: string;
  readonly label: string;
  readonly units: bigint;
  /** The bar segment and legend dot. */
  readonly color: string;
  readonly note?: string;
}

function unitsOf(raw: string | undefined): bigint {
  return raw && /^\d+$/.test(raw) ? BigInt(raw) : 0n;
}

/**
 * The chain's own coin split into what can be spent, what is staked or on
 * its way out, and what staking has earned: one bar for the proportions, one
 * row per part with its amount and value.
 */
function CoinBreakdown({
  parts,
  show,
  fiat,
  ticker,
}: {
  parts: readonly CoinPart[];
  show: (raw: string) => string;
  fiat: (raw: string) => string | null;
  ticker: string;
}) {
  const total = parts.reduce((sum, part) => sum + part.units, 0n);
  return (
    <div className="pb-1.5">
      <div
        className="mt-1 flex h-2 w-full gap-[2px] overflow-hidden rounded-full bg-[var(--z-glass-2)]"
        role="img"
        aria-label={parts
          .filter((part) => part.units > 0n)
          .map((part) => `${part.label} ${total > 0n ? Math.round(Number((part.units * 1000n) / total) / 10) : 0}%`)
          .join(", ")}
      >
        {total > 0n
          ? parts
              .filter((part) => part.units > 0n)
              .map((part) => (
                <span
                  key={part.key}
                  className="h-full rounded-full"
                  style={{
                    background: part.color,
                    // A sliver stays visible: 0.01% of a balance is still there.
                    flexGrow: Math.max(Number((part.units * 10_000n) / total), 60),
                    flexBasis: 0,
                  }}
                />
              ))
          : null}
      </div>
      <ul className="mt-2 flex flex-col">
        {parts.map((part) => {
          const value = fiat(part.units.toString());
          return (
            <li key={part.key} className="flex items-center gap-2.5 py-1.5">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: part.color }} />
              <span className="min-w-0 flex-1">
                <span className="block text-[11.5px] text-fg">{part.label}</span>
                {part.note ? <span className="block text-[9.5px] text-fg-dim">{part.note}</span> : null}
              </span>
              <span className="text-right">
                <span className="block font-mono text-[11.5px] font-semibold tabular-nums text-fg">
                  {show(part.units.toString())}
                  <span className="ml-1 text-[9.5px] font-medium text-fg-muted">{ticker}</span>
                </span>
                {value ? (
                  <span className="block font-mono text-[9.5px] tabular-nums text-fg-muted">{value}</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A fact about the network, with an optional copy button. */
function AboutRow({
  label,
  value,
  title,
  onCopy,
  extra,
}: {
  label: string;
  value: string;
  title?: string;
  onCopy?: () => void;
  extra?: ReactNode;
}) {
  return (
    <div className="flex min-h-[34px] items-center justify-between gap-3 border-b border-[var(--z-line)] py-1.5 last:border-b-0">
      <span className="shrink-0 text-[11px] text-fg-muted">{label}</span>
      <span className="flex min-w-0 items-center justify-end gap-1">
        <span className="min-w-0 truncate font-mono text-[10.5px] text-fg" title={title ?? value}>
          {value}
        </span>
        {onCopy ? (
          <button
            type="button"
            onClick={onCopy}
            aria-label={`Copy ${label.toLowerCase()}`}
            className={cn(
              "inline-flex size-6 shrink-0 items-center justify-center rounded-full text-accent",
              "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
              focusRing,
            )}
          >
            <IconCopy width={12} height={12} />
          </button>
        ) : null}
        {extra}
      </span>
    </div>
  );
}

/** `api.example.com` from an endpoint URL, or the URL as given. */
function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * One enabled chain, the page a network on Home opens. Top to bottom, the
 * way a holder reads it: what the account holds here and what it is worth,
 * what can be done with it, how the chain's own coin splits between spendable,
 * staked and earned, the other tokens by value, the latest activity, and the
 * facts about the network last.
 */
export function ChainDetailScreen({
  chain,
  balance,
  price,
  prices,
  loading,
  onBack,
  onNavigate,
  onOpenTx,
}: {
  chain: ChainAccountView;
  balance?: ChainBalance;
  price?: SpotPrice;
  /** Every quote, so the tokens held here are valued as Home values them. */
  prices: PriceMap;
  loading: boolean;
  onBack: () => void;
  onNavigate: (route: PopupRoute, chainId: string) => void;
  onOpenTx: (item: ActivityItem) => void;
}) {
  const { settings, hidden } = usePrefs();
  const toast = useToast();
  // Rows re-render with token facts proven after this page opened.
  const identify = useHeldIdentify();
  const entry = chain.entry;
  const ticker = chainTicker(entry);
  const currency = (settings.currency ?? "USD").toUpperCase();
  const live = settings.liveBalances;
  const { rows: activity, loading: activityLoading } = useActivity([chain.chainId], live);
  const recent = activity.slice(0, RECENT_ROWS);
  // Only 118 of the 332 registry chains declare `cosmwasm`, so the NFT row is
  // usually the disabled one. It says why rather than disappearing, because a
  // missing entry reads as a bug and an empty NFT list reads as "you own none".
  const nftSupport = nftChainSupport(chain.chainId);

  // The same rows and values Home shows for this chain: the coin's row counts
  // what is staked and earned, and a token is valued only through a proven
  // identity (lib/home-assets.ts).
  const assets = useMemo(
    () =>
      balance
        ? homeAssets(
            [
              {
                chainId: chain.chainId,
                chainName: entry.chainName,
                network: entry.network,
                coinDenom: ticker,
                coinMinimalDenom: entry.coinMinimalDenom,
                coinDecimals: entry.coinDecimals,
                ...(chain.iconUrl ? { iconUrl: chain.iconUrl } : {}),
              },
            ],
            { [chain.chainId]: balance },
            prices,
            identify,
          )
        : [],
    [balance, chain.chainId, chain.iconUrl, entry, identify, prices, ticker],
  );
  const tokens = assets.filter((asset) => asset.token.kind !== "native" && asset.token.amount !== "0");
  const unpriced = tokens.filter((asset) => asset.fiatValue === null).length;
  const priced = assets.filter((asset) => asset.fiatValue !== null);
  const totalFiat = priced.length > 0 ? priced.reduce((sum, asset) => sum + (asset.fiatValue ?? 0), 0) : null;

  // The chain's own coin, shown the way Home's row for it reads.
  const coin = balance ? identify(chain.chainId, { denom: balance.denom, decimals: balance.decimals }) : null;
  // History amounts of a held coin nothing names use its balance row's scale,
  // as Home and the Activity screen do.
  const heldBalances = balance ? { [chain.chainId]: balance } : undefined;
  const show = (raw: string | undefined) => {
    if (hidden) return "••••";
    if (!raw || !coin) return NO_VALUE;
    return formatTokenAmount(raw, coin, "list");
  };
  /** Fiat for a base-unit amount of the coin, or null when this chain has no price. */
  const fiat = (raw: string | undefined) => {
    if (hidden || !raw || !coin?.decimalsKnown || !price) return null;
    return formatFiat(toWholeCoins(raw, coin.decimals) * price.price, currency);
  };

  const available = unitsOf(balance?.available);
  const staked = unitsOf(balance?.staked);
  const unbonding = unitsOf(balance?.unbonding);
  const rewards = unitsOf(balance?.rewards);
  const coinTotal = available + staked + unbonding + rewards;
  const parts: CoinPart[] = [
    { key: "available", label: "Available", units: available, color: "var(--z-accent)", note: "Ready to send or swap" },
    { key: "staked", label: "Staked", units: staked, color: "var(--z-info)" },
    ...(unbonding > 0n
      ? [{ key: "unbonding", label: "Unbonding", units: unbonding, color: "var(--z-warning)", note: "On its way back to available" }]
      : []),
    { key: "rewards", label: "Rewards", units: rewards, color: "var(--z-success)", note: rewards > 0n ? "Ready to claim" : undefined },
  ];

  async function copy(value: string, what: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast(`${what} copied`, { meta: what === "Address" ? shortAddress(value) : value });
    } catch {
      toast(`Could not copy the ${what.toLowerCase()}`, { tone: "danger" });
    }
  }

  async function copyDenom(denom: string) {
    try {
      await navigator.clipboard.writeText(denom);
      toast("Denom copied", { meta: shortDenom(denom) });
    } catch {
      toast("Could not copy the denom", { tone: "danger" });
    }
  }

  const heroValue = hidden
    ? "••••"
    : totalFiat !== null
      ? formatFiat(totalFiat, currency)
      : balance
        ? `${show(coinTotal.toString())} ${ticker}`
        : null;
  const heroDetail = !balance
    ? null
    : totalFiat !== null
      ? [
          `${show(coinTotal.toString())} ${ticker}`,
          tokens.length > 0 ? `${tokens.length} token${tokens.length === 1 ? "" : "s"}` : null,
          unpriced > 0 ? `${unpriced} without a price` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : `No price for ${ticker} yet`;
  const host = hostOf(entry.rest);
  const registry = isUserAddedChain(chain.chainId)
    ? "Added by you"
    : entry.inCosmosRegistry
      ? "Cosmos chain registry"
      : "Zunia network list";

  return (
    <ScreenScaffold
      title={entry.chainName}
      onBack={onBack}
      right={
        balance?.retired ? (
          <Pill tone="neutral">retired</Pill>
        ) : entry.network === "testnet" ? (
          <Pill tone="warning">testnet</Pill>
        ) : (
          <Pill tone="success">mainnet</Pill>
        )
      }
    >
      <div className="flex flex-col gap-3 pb-2 pt-1">
        {/* What the account holds here, and what it is worth. */}
        <section className="rounded-[20px] border border-[var(--z-line)] bg-[var(--z-glass)] px-4 pb-4 pt-3.5">
          <div className="flex items-center gap-2.5">
            <TokenLogo
              src={chain.iconUrl}
              symbol={entry.chainName}
              size={30}
              verified={entry.inCosmosRegistry}
              verifiedLabel="Listed in the Cosmos chain registry"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[11.5px] font-medium text-fg-muted">Total balance</p>
              <p className="truncate font-mono text-[9.5px] text-fg-dim">{entry.chainId}</p>
            </div>
            {price ? (
              <a
                href={price.source?.url}
                target="_blank"
                rel="noopener noreferrer"
                title={
                  price.source
                    ? `Price from the ${price.source.pair} pool on ${price.source.name}`
                    : `1 ${ticker} in ${currency}`
                }
                aria-label={`1 ${ticker} is ${formatFiatPrice(price.price, currency)}, ${price.change24h >= 0 ? "up" : "down"} ${Math.abs(price.change24h).toFixed(1)}% in 24 hours${price.source ? `, price from ${price.source.name}` : ""}`}
                className={cn(
                  "flex shrink-0 flex-col items-end rounded-[10px] px-1.5 py-1",
                  price.source ? "hover:bg-[var(--z-state-hover)]" : "pointer-events-none",
                  focusRing,
                )}
              >
                <span className="font-mono text-[10.5px] font-semibold tabular-nums text-fg">
                  {formatFiatPrice(price.price, currency)}
                </span>
                <span
                  className={cn(
                    "flex items-center gap-[3px] font-mono text-[9.5px] tabular-nums",
                    price.change24h >= 0 ? "text-[var(--z-success)]" : "text-[var(--z-danger)]",
                  )}
                >
                  {/* The icon carries the direction, so the figure has no sign. */}
                  {price.change24h >= 0 ? (
                    <IconTrendUp width={11} height={11} strokeWidth={2.4} />
                  ) : (
                    <IconTrendDown width={11} height={11} strokeWidth={2.4} />
                  )}
                  {Math.abs(price.change24h).toFixed(1)}%
                  {price.source ? <span className="ml-0.5 text-fg-dim">· {price.source.name}</span> : null}
                </span>
              </a>
            ) : null}
          </div>
          <p className="mt-3.5 min-h-[30px] text-[30px] font-semibold leading-none tracking-[-0.045em] tabular-nums text-fg [overflow-wrap:anywhere]">
            {loading && !balance ? <Spinner /> : (heroValue ?? NO_VALUE)}
          </p>
          {heroDetail ? <p className="mt-2 font-mono text-[10.5px] text-fg-muted">{heroDetail}</p> : null}
        </section>

        {/* Anything that changes how to read the page comes before the page. */}
        {balance?.retired ? (
          <Callout tone="info" title="Network retired">
            This network has been shut down, so Zunia no longer reads it. Your address is still derived locally.
          </Callout>
        ) : null}
        {balance?.error ? (
          <Callout tone="warning" title="Could not reach this chain">
            {balance.error}. Your address is still derived locally. Open Receive to copy it or show the QR.
          </Callout>
        ) : null}
        {!live ? (
          <Callout tone="info" title="Balances are off">
            Turn on live balances from Home to load amounts and recent transactions for this network.
          </Callout>
        ) : null}

        <section className="flex gap-2">
          <Action
            label="Send"
            primary
            icon={<IconSend width={18} height={18} />}
            onClick={() => onNavigate("send", chain.chainId)}
          />
          <Action
            label="Deposit"
            icon={<IconReceive width={18} height={18} />}
            onClick={() => onNavigate("receive", chain.chainId)}
          />
          {SWAP_ENABLED ? (
            <Action
              label="Swap"
              icon={<IconSwap width={18} height={18} />}
              onClick={() => onNavigate("swap", chain.chainId)}
            />
          ) : null}
          <Action
            label="Stake"
            icon={<IconStake width={18} height={18} />}
            onClick={() => onNavigate("earn", chain.chainId)}
          />
        </section>

        {balance && !balance.retired ? (
          <Section
            title={ticker}
            action={
              <SectionLink
                label={rewards > 0n ? "Claim rewards" : "Staking"}
                onClick={() => onNavigate("earn", chain.chainId)}
              />
            }
          >
            <CoinBreakdown parts={parts} show={(raw) => show(raw)} fiat={(raw) => fiat(raw)} ticker={ticker} />
          </Section>
        ) : null}

        {tokens.length > 0 ? (
          <Section title="Tokens" count={tokens.length}>
            <ul className="divide-y divide-[var(--z-line)] pb-1">
              {tokens.map((asset) => (
                <TokenRow
                  key={asset.key}
                  asset={asset}
                  hidden={hidden}
                  currency={currency}
                  onCopy={(denom) => void copyDenom(denom)}
                />
              ))}
            </ul>
          </Section>
        ) : null}

        <Section
          title="Recent activity"
          action={live && recent.length > 0 ? (
            <SectionLink label="See all" onClick={() => onNavigate("activity", chain.chainId)} />
          ) : undefined}
        >
          {!live ? (
            <p className="pb-2 text-[11.5px] leading-relaxed text-fg-dim">
              Turn on live balances to read this network&rsquo;s history from its public endpoint.
            </p>
          ) : activityLoading && recent.length === 0 ? (
            <ListSkeleton rows={3} label="Loading recent activity" />
          ) : recent.length === 0 ? (
            <div className="pb-2">
              <EmptyState
                icon={<IconActivity width={16} height={16} />}
                title="No recent activity"
                description="Transfers that touch this address on this network show up here."
              />
            </div>
          ) : (
            <ul className="flex flex-col pb-1">
              {recent.map((item) => (
                <li key={`${item.chainId}:${item.hash}`} className="border-b border-[var(--z-line)] last:border-b-0">
                  <button
                    type="button"
                    onClick={() => onOpenTx(item)}
                    className={cn(
                      "-mx-1.5 flex w-[calc(100%+12px)] items-center gap-2.5 rounded-[10px] px-1.5 py-2.5 text-left",
                      "hover:bg-[var(--z-state-hover)]",
                      focusRing,
                    )}
                  >
                    <ActivityBadge kind={item.kind} messageType={item.messageType} success={item.success} />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[11.5px] font-medium leading-snug text-fg [overflow-wrap:anywhere]">
                        {item.title}
                      </span>
                      <span className="mt-[2px] flex min-w-0 font-mono text-[8.5px] text-fg-dim">
                        <span className="truncate">{shortAddressesIn(item.subtitle)}</span>
                        <span className="shrink-0 whitespace-pre"> · {relativeTime(item.timestamp)}</span>
                      </span>
                    </span>
                    <ActivityAmountText item={item} hidden={hidden} balances={heldBalances} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Collectibles: a row that can carry a sentence when the chain cannot hold NFTs. */}
        <button
          type="button"
          disabled={!nftSupport.supported}
          onClick={() => onNavigate("nft", chain.chainId)}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-[16px] border border-[var(--z-line)] bg-[var(--z-glass)] px-3.5 py-2.5 text-left",
            "hover:bg-[var(--z-state-hover)] disabled:cursor-not-allowed disabled:hover:bg-[var(--z-glass)]",
            focusRing,
          )}
        >
          <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[9px] border border-[var(--z-line)] text-fg-muted">
            <IconNft width={15} height={15} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] font-semibold text-fg">NFTs</span>
            <span className="mt-0.5 block text-[10px] leading-snug text-fg-muted">
              {nftSupport.supported ? "CW721 collections held by this address." : nftSupport.reason}
            </span>
          </span>
          {nftSupport.supported ? <IconChevronRight width={14} height={14} className="shrink-0 text-fg-dim" /> : null}
        </button>

        <Section title="About this network">
          <div className="pb-1">
            <AboutRow
              label="Your address"
              value={shortAddress(chain.address)}
              title={chain.address}
              onCopy={() => void copy(chain.address, "Address")}
              extra={
                <button
                  type="button"
                  onClick={() => onNavigate("receive", chain.chainId)}
                  aria-label="Show the address as a QR code"
                  className={cn(
                    "inline-flex size-6 shrink-0 items-center justify-center rounded-full text-accent",
                    "transition-colors duration-[var(--z-duration-base)] hover:bg-[var(--z-state-hover)]",
                    focusRing,
                  )}
                >
                  <IconQr width={12} height={12} />
                </button>
              }
            />
            <AboutRow label="Chain ID" value={entry.chainId} onCopy={() => void copy(entry.chainId, "Chain ID")} />
            <AboutRow label="Coin" value={`${ticker} · ${entry.coinDecimals} decimals`} />
            {feeTicker(entry) !== ticker ? <AboutRow label="Fees paid in" value={feeTicker(entry)} /> : null}
            <AboutRow label="Address prefix" value={entry.bech32Prefix} />
            <AboutRow label="Derivation path" value={`m/44'/${entry.coinType}'/0'/0`} />
            <AboutRow label="Listed in" value={registry} />
            {host ? <AboutRow label="Data from" value={host} title={entry.rest} /> : null}
          </div>
        </Section>
      </div>
    </ScreenScaffold>
  );
}
