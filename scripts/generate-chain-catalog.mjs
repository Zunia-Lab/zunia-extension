#!/usr/bin/env node
/**
 * Builds lib/chain-catalog.generated.ts from the sibling zunia-chain-registry checkout,
 * plus a JSON copy the Flutter app bundles so both platforms read one catalog.
 * Mainnets and testnets are both emitted; icons resolve to bundled assets when present,
 * otherwise to the registry raw URL.
 *
 * Also asks the official cosmos/chain-registry (via cosmos.directory + the
 * GitHub testnets tree) whether each chain_id is listed, and asks Cosmostation
 * chainlist for the directory name their validator monikers live under. Those
 * two lookups replace the hand-maintained slug map that used to live in the
 * logo resolver.
 *
 * Endpoint health: unless --no-probe is given, every chain's rest/rpc is probed
 * (chain id must match, latest block under two hours old), with the
 * cosmos/chain-registry addresses for the same chain id as replacements and
 * fallbacks. Chains cosmos/chain-registry marks "killed" are emitted with
 * status "killed". --no-probe keeps the zunia-chain-registry values untouched
 * and emits no health fields.
 *
 * Usage: node scripts/generate-chain-catalog.mjs [--registry ../zunia-chain-registry]
 *          [--no-probe] [--chain-registry <local cosmos/chain-registry clone>]
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  hostGate,
  mapLimit,
  probeRest,
  probeRpc,
  parsePreviousCatalog,
  registryAddresses,
  resolveChainEndpoints,
  withRetries,
} from "./lib/endpoint-health.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {
    registry: path.resolve(rootDir, "../zunia-chain-registry"),
    probe: true,
    chainRegistry: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--no-probe") args.probe = false;
    if (argv[i] === "--chain-registry" && argv[i + 1]) {
      args.chainRegistry = path.resolve(argv[i + 1]);
      i += 1;
    }
    if (argv[i] === "--registry" && argv[i + 1]) {
      args.registry = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return args;
}

/**
 * The `ethsecp256k1` type URL a chain's nodes decode, when it is not Ethermint's:
 * the registry's explicit field (Injective), else Keplr's flags
 * (`eth-secp256k1-cosmos` → cosmos/evm, `eth-secp256k1-initia` → Initia).
 * Same rule as `ethPubKeyTypeUrlOf` in lib/chain-catalog.ts.
 */
function ethPubKeyTypeUrlOf(raw) {
  if (typeof raw.ethPubKeyTypeUrl === "string" && raw.ethPubKeyTypeUrl.startsWith("/")) {
    return raw.ethPubKeyTypeUrl;
  }
  const features = Array.isArray(raw.features) ? raw.features : [];
  if (features.includes("eth-secp256k1-cosmos")) return "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey";
  if (features.includes("eth-secp256k1-initia")) return "/initia.crypto.v1beta1.ethsecp256k1.PubKey";
  return undefined;
}

const TESTNET_HINT = /(testnet|devnet|test-net|-test\b|localnet)/i;

function catalogCurrencies(raw) {
  const rows = Array.isArray(raw.currencies) ? raw.currencies : [];
  return rows
    .filter(
      (row) =>
        row &&
        typeof row.coinDenom === "string" &&
        row.coinDenom &&
        typeof row.coinMinimalDenom === "string" &&
        row.coinMinimalDenom,
    )
    .map((row) => {
      const currency = {
        coinDenom: row.coinDenom,
        coinMinimalDenom: row.coinMinimalDenom,
        coinDecimals: typeof row.coinDecimals === "number" ? row.coinDecimals : 6,
      };
      if (typeof row.coinGeckoId === "string" && row.coinGeckoId) {
        currency.coinGeckoId = row.coinGeckoId;
      }
      return currency;
    });
}

function isTestnet(fileName, chain) {
  return (
    TESTNET_HINT.test(fileName) ||
    TESTNET_HINT.test(chain.chainName ?? "") ||
    TESTNET_HINT.test(chain.chainId ?? "")
  );
}

function slugify(value) {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "")
    .replace(/^-+|-+$/g, "");
}

function logoSlugsFor({
  chainId,
  chainName,
  identifier,
  registrySlug,
  cosmostationSlug,
}) {
  const slugs = [];
  const push = (value) => {
    const slug = slugify(value);
    if (slug && !slugs.includes(slug)) slugs.push(slug);
  };
  push(cosmostationSlug);
  push(registrySlug);
  push(identifier);
  push(chainName?.replace(/\s+/g, ""));
  push(chainName);
  push(chainId.replace(/_\d+-\d+$/, "").replace(/-\d+$/, ""));
  push(chainId);
  return slugs;
}

async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  const n = Math.min(concurrency, Math.max(items.length, 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

async function fetchJson(url, { timeoutMs = 15_000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "user-agent": "zunia-chain-catalog", ...headers },
    });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Official cosmos/chain-registry membership, keyed by chain_id.
 * Mainnets come from cosmos.directory (the public registry index).
 * Testnets are not in that index, so we read chain.json from GitHub.
 */
async function fetchOfficialRegistry() {
  const byChainId = new Map();
  try {
    const data = await fetchJson("https://chains.cosmos.directory/");
    for (const chain of data.chains ?? []) {
      if (typeof chain.chain_id !== "string" || !chain.chain_id) continue;
      const slug = chain.chain_name ?? chain.path ?? chain.name;
      byChainId.set(chain.chain_id, {
        chainName: slug,
        path: chain.path ?? slug,
      });
    }
  } catch (err) {
    console.warn(`  cosmos.directory: ${err.message}`);
  }

  try {
    const listing = await fetchJson(
      "https://api.github.com/repos/cosmos/chain-registry/contents/testnets",
    );
    const dirs = (Array.isArray(listing) ? listing : [])
      .filter((row) => row?.type === "dir" && typeof row.name === "string")
      .map((row) => row.name);
    await mapPool(dirs, 16, async (name) => {
      try {
        const chain = await fetchJson(
          `https://raw.githubusercontent.com/cosmos/chain-registry/master/testnets/${name}/chain.json`,
          { timeoutMs: 8_000 },
        );
        if (typeof chain.chain_id === "string" && chain.chain_id) {
          const slug = chain.chain_name ?? name;
          if (!byChainId.has(chain.chain_id)) {
            byChainId.set(chain.chain_id, { chainName: slug, path: slug });
          }
        }
      } catch {
        /* folder without chain.json */
      }
    });
  } catch (err) {
    console.warn(`  cosmos testnets: ${err.message}`);
  }

  return byChainId;
}

/**
 * Status and public endpoints from cosmos/chain-registry, keyed by chain_id.
 * Reads a local clone when given (CI and tests), else GitHub: the two
 * directory listings, then each chain.json. Mainnets come before testnets so a
 * chain id listed twice keeps the mainnet's endpoints first.
 * Rows: { status, rest: string[], rpc: string[] }; a chain id found under more
 * than one folder is "killed" only when every row is.
 */
async function fetchRegistryApis(localDir) {
  const rows = [];
  const add = (chain) => {
    if (typeof chain?.chain_id !== "string" || !chain.chain_id) return;
    rows.push({
      chainId: chain.chain_id,
      status: chain.status,
      rest: registryAddresses(chain.apis?.rest),
      rpc: registryAddresses(chain.apis?.rpc),
    });
  };
  const readLocal = (dir, name) => {
    try {
      add(JSON.parse(fs.readFileSync(path.join(dir, name, "chain.json"), "utf8")));
    } catch {
      /* folder without chain.json */
    }
  };
  const listLocal = (dir) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !/^[_.]/.test(d.name) && d.name !== "testnets")
          .map((d) => d.name)
          .sort()
      : [];

  if (localDir) {
    for (const name of listLocal(localDir)) readLocal(localDir, name);
    const testnets = path.join(localDir, "testnets");
    for (const name of listLocal(testnets)) readLocal(testnets, name);
  } else {
    const headers = process.env.GITHUB_TOKEN
      ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {};
    const list = async (sub) => {
      const listing = await fetchJson(
        `https://api.github.com/repos/cosmos/chain-registry/contents/${sub}`.replace(/\/$/, ""),
        { headers },
      );
      return (Array.isArray(listing) ? listing : [])
        .filter(
          (row) =>
            row?.type === "dir" && !/^[_.]/.test(row.name) && row.name !== "testnets",
        )
        .map((row) => row.name);
    };
    for (const prefix of ["", "testnets/"]) {
      const names = await list(prefix.replace(/\/$/, ""));
      const fetched = await mapPool(names, 16, async (name) => {
        try {
          return await fetchJson(
            `https://raw.githubusercontent.com/cosmos/chain-registry/master/${prefix}${name}/chain.json`,
            { timeoutMs: 10_000 },
          );
        } catch {
          return null;
        }
      });
      for (const chain of fetched) add(chain);
    }
  }

  const byChainId = new Map();
  for (const row of rows) {
    const prev = byChainId.get(row.chainId);
    if (!prev) {
      byChainId.set(row.chainId, { status: row.status, rest: row.rest, rpc: row.rpc });
      continue;
    }
    prev.status = prev.status === "killed" && row.status === "killed" ? "killed" : row.status === "killed" ? prev.status : row.status;
    prev.rest = [...new Set([...prev.rest, ...row.rest])];
    prev.rpc = [...new Set([...prev.rpc, ...row.rpc])];
  }
  return byChainId;
}

/** Cosmostation chainlist folder name for each cosmos chain_id. */
async function fetchCosmostationSlugs() {
  const byChainId = new Map();
  let folders = [];
  try {
    const listing = await fetchJson(
      "https://api.github.com/repos/cosmostation/chainlist/contents/chain",
    );
    folders = (Array.isArray(listing) ? listing : [])
      .filter((row) => row?.type === "dir" && typeof row.name === "string")
      .map((row) => row.name);
  } catch (err) {
    console.warn(`  cosmostation list: ${err.message}`);
    return byChainId;
  }

  await mapPool(folders, 20, async (name) => {
    try {
      const param = await fetchJson(
        `https://raw.githubusercontent.com/cosmostation/chainlist/main/chain/${name}/param_2.json`,
        { timeoutMs: 8_000 },
      );
      const id = param.chain_id_cosmos ?? param.chain_id;
      if (typeof id === "string" && id) byChainId.set(id, name);
    } catch {
      /* evm-only folder, or no param file */
    }
  });
  return byChainId;
}

function readRegistry(registryDir, official, cosmostation) {
  const chainsDir = path.join(registryDir, "cosmos");
  if (!fs.existsSync(chainsDir)) {
    throw new Error(`Registry not found at ${chainsDir}`);
  }
  const bundledIcons = new Set(
    fs.existsSync(path.join(rootDir, "public/chains"))
      ? fs.readdirSync(path.join(rootDir, "public/chains"))
      : [],
  );

  const entries = [];
  for (const file of fs.readdirSync(chainsDir).sort()) {
    if (!file.endsWith(".json")) continue;
    const raw = JSON.parse(
      fs.readFileSync(path.join(chainsDir, file), "utf8"),
    );
    const chainId = raw.chainId;
    const prefix = raw.bech32Config?.bech32PrefixAccAddr;
    const currency = raw.currencies?.[0];
    if (!chainId || !prefix || !currency?.coinDenom) continue;

    const fee = raw.feeCurrencies?.[0] ?? currency;
    const localIcon = `${chainId}.png`;
    const identifier = file.replace(/\.json$/, "");
    const fromIcon = raw.chainSymbolImageUrl?.match(/\/images\/([^/]+)\//)?.[1];
    const officialRow = official.get(chainId);
    const registrySlug = officialRow?.chainName ?? officialRow?.path;
    entries.push({
      chainId,
      chainName: raw.chainName ?? chainId,
      bech32Prefix: prefix,
      coinType: raw.bip44?.coinType ?? 118,
      network: isTestnet(file, raw) ? "testnet" : "mainnet",
      coinDenom: currency.coinDenom,
      coinMinimalDenom: currency.coinMinimalDenom,
      coinDecimals: currency.coinDecimals ?? 6,
      feeDenom: fee.coinDenom,
      feeMinimalDenom: fee.coinMinimalDenom,
      feeDecimals: fee.coinDecimals ?? currency.coinDecimals ?? 6,
      gasPriceStep: fee.gasPriceStep,
      // Registry capability flags, carried through verbatim.
      //
      // These decide whether a chain can hold CW721 tokens at all: 118 of the
      // 332 rows declare "cosmwasm" and the NFT surface refuses to query the
      // rest. Dropping the array - which this script used to do - left every
      // client unable to tell "this chain has no CosmWasm" from "we did not
      // check", and the only honest thing a client could then render was an
      // empty list. `undefined` stays distinct from `[]`: 19 registry rows
      // publish no feature list at all, and "absent" is not "declared none".
      features: Array.isArray(raw.features) ? raw.features : undefined,
      currencies: catalogCurrencies(raw),
      ethPubKeyTypeUrl: ethPubKeyTypeUrlOf(raw),
      // Only ~40% of the registry carries a price id; the rest stay unpriced.
      coinGeckoId: currency.coinGeckoId ?? raw.stakeCurrency?.coinGeckoId,
      rpc: raw.rpc,
      rest: raw.rest,
      iconPath: bundledIcons.has(localIcon) ? `/chains/${localIcon}` : undefined,
      iconUrl: raw.chainSymbolImageUrl,
      registrySlug,
      inCosmosRegistry: Boolean(officialRow),
      logoSlugs: logoSlugsFor({
        chainId,
        chainName: raw.chainName ?? chainId,
        identifier: fromIcon ?? identifier,
        registrySlug,
        cosmostationSlug: cosmostation.get(chainId),
      }),
    });
  }
  return entries;
}

function serialize(entries) {
  const lines = entries.map((e) => {
    const parts = [
      `chainId: ${JSON.stringify(e.chainId)}`,
      `chainName: ${JSON.stringify(e.chainName)}`,
      `bech32Prefix: ${JSON.stringify(e.bech32Prefix)}`,
      `coinType: ${e.coinType}`,
      `network: ${JSON.stringify(e.network)}`,
      `coinDenom: ${JSON.stringify(e.coinDenom)}`,
      `coinMinimalDenom: ${JSON.stringify(e.coinMinimalDenom)}`,
      `coinDecimals: ${e.coinDecimals}`,
      `feeDenom: ${JSON.stringify(e.feeDenom)}`,
      `feeMinimalDenom: ${JSON.stringify(e.feeMinimalDenom)}`,
      `feeDecimals: ${e.feeDecimals}`,
    ];
    if (e.gasPriceStep) {
      parts.push(`gasPriceStep: ${JSON.stringify(e.gasPriceStep)}`);
    }
    // Emitted only when the registry row has one, so `features === undefined`
    // keeps meaning "this chain publishes no list" rather than "no features".
    if (e.features) {
      parts.push(`features: ${JSON.stringify(e.features)}`);
    }
    if (e.ethPubKeyTypeUrl) {
      parts.push(`ethPubKeyTypeUrl: ${JSON.stringify(e.ethPubKeyTypeUrl)}`);
    }
    if (e.currencies?.length) {
      parts.push(`currencies: ${JSON.stringify(e.currencies)}`);
    }
    if (e.coinGeckoId) {
      parts.push(`coinGeckoId: ${JSON.stringify(e.coinGeckoId)}`);
    }
    if (e.rpc) parts.push(`rpc: ${JSON.stringify(e.rpc)}`);
    if (e.rest) parts.push(`rest: ${JSON.stringify(e.rest)}`);
    if (e.rpcFallbacks?.length) parts.push(`rpcFallbacks: ${JSON.stringify(e.rpcFallbacks)}`);
    if (e.restFallbacks?.length) parts.push(`restFallbacks: ${JSON.stringify(e.restFallbacks)}`);
    if (e.status) parts.push(`status: ${JSON.stringify(e.status)}`);
    if (e.iconPath) parts.push(`iconPath: ${JSON.stringify(e.iconPath)}`);
    if (e.iconUrl) parts.push(`iconUrl: ${JSON.stringify(e.iconUrl)}`);
    if (e.registrySlug) {
      parts.push(`registrySlug: ${JSON.stringify(e.registrySlug)}`);
    }
    parts.push(`inCosmosRegistry: ${e.inCosmosRegistry ? "true" : "false"}`);
    if (e.logoSlugs?.length) {
      parts.push(`logoSlugs: ${JSON.stringify(e.logoSlugs)}`);
    }
    return `  { ${parts.join(", ")} },`;
  });

  return `// Generated by scripts/generate-chain-catalog.mjs. Do not edit by hand.
import type { CatalogEntry } from "./chain-catalog";

export const CHAIN_CATALOG: readonly CatalogEntry[] = [
${lines.join("\n")}
];
`;
}

/** Probes every chain and writes rest/rpc/fallbacks/status onto its entry. Returns a summary. */
async function applyEndpointHealth(entries, apis, previous) {
  const gate = hostGate();
  const cache = new Map();
  const probe = (kind, fn) => (url, chainId) => {
    const key = `${kind} ${url} ${chainId}`;
    if (!cache.has(key)) cache.set(key, gate(url, () => fn(url, chainId)));
    return cache.get(key);
  };
  // A failed probe is retried (longer timeout each time) before it counts as dead.
  const probes = {
    rest: probe("rest", withRetries((url, id, opts) => probeRest(url, id, opts))),
    rpc: probe("rpc", withRetries((url, id, opts) => probeRpc(url, id, opts))),
  };
  let done = 0;
  const resolved = await mapLimit(entries, 8, async (entry) => {
    const out = await resolveChainEndpoints(
      { chainId: entry.chainId, rest: entry.rest, rpc: entry.rpc, previous: previous.get(entry.chainId) },
      apis.get(entry.chainId),
      probes,
    );
    done += 1;
    if (done % 50 === 0) console.log(`  probed ${done}/${entries.length}`);
    return out;
  });
  const changed = { rest: 0, rpc: 0 };
  const counts = { mainnet: { live: 0, killed: 0, unreachable: 0 }, testnet: { live: 0, killed: 0, unreachable: 0 } };
  entries.forEach((entry, i) => {
    const r = resolved[i];
    const before = previous.get(entry.chainId);
    if (r.rest !== (before?.rest ?? entry.rest)) changed.rest += 1;
    if (r.rpc !== (before?.rpc ?? entry.rpc)) changed.rpc += 1;
    entry.rest = r.rest;
    entry.rpc = r.rpc;
    entry.restFallbacks = r.restFallbacks;
    entry.rpcFallbacks = r.rpcFallbacks;
    entry.status = r.status;
    counts[entry.network][r.status] += 1;
  });
  return { changed, counts };
}

const { registry, probe, chainRegistry } = parseArgs(process.argv.slice(2));
console.log("chain catalog: resolving cosmos registry + Cosmostation slugs…");
const [official, cosmostation] = await Promise.all([
  fetchOfficialRegistry(),
  fetchCosmostationSlugs(),
]);
const entries = readRegistry(registry, official, cosmostation);
let health = null;
if (probe) {
  console.log("chain catalog: probing endpoints (8 s timeout, 2 retries at 15 s, 8 chains at a time)…");
  const apis = await fetchRegistryApis(chainRegistry);
  if (apis.size === 0) throw new Error("cosmos/chain-registry returned no chains; refusing to probe blind");
  // Start from the last generated catalog so two runs agree unless an endpoint really changed.
  const previousFile = path.join(rootDir, "lib/chain-catalog.generated.ts");
  const previous = fs.existsSync(previousFile)
    ? parsePreviousCatalog(fs.readFileSync(previousFile, "utf8"))
    : new Map();
  health = await applyEndpointHealth(entries, apis, previous);
}
const outFile = path.join(rootDir, "lib/chain-catalog.generated.ts");
fs.writeFileSync(outFile, serialize(entries));

// Flutter and the dashboard read the same rows from a JSON copy. iconPath is
// web-only to this package, so drop it and leave them on the registry URL.
const portableJson = `${JSON.stringify(
  entries.map(({ iconPath: _iconPath, ...rest }) => rest),
  null,
  0,
)}\n`;

for (const target of [
  "../zunia-mobile/assets/chains/catalog.json",
  "../zunia-dashboard/src/data/chain-catalog.json",
]) {
  const outPath = path.resolve(rootDir, target);
  // Only write into sibling checkouts that actually exist.
  if (!fs.existsSync(path.dirname(path.dirname(outPath)))) continue;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, portableJson);
}

const mainnets = entries.filter((e) => e.network === "mainnet").length;
const listed = entries.filter((e) => e.inCosmosRegistry).length;
console.log(
  `chain catalog: ${entries.length} chains (${mainnets} mainnet, ${
    entries.length - mainnets
  } testnet) → ${path.relative(rootDir, outFile)}`,
);
console.log(
  `  cosmos chain-registry: ${listed} listed, ${
    entries.length - listed
  } not listed (${official.size} official ids, ${cosmostation.size} Cosmostation slugs)`,
);

// Printed because the NFT and swap surfaces are gated on it: a drop to zero
// here means every client silently loses CW721 support.
const cosmwasm = entries.filter((e) => e.features?.includes("cosmwasm")).length;
const noFeatures = entries.filter((e) => !e.features).length;
console.log(
  `  features: ${cosmwasm} declare cosmwasm, ${noFeatures} publish no feature list`,
);
if (health) {
  for (const network of ["mainnet", "testnet"]) {
    const c = health.counts[network];
    console.log(`  ${network}: ${c.live} live, ${c.killed} killed, ${c.unreachable} unreachable`);
  }
  console.log(
    `  primary endpoints changed: ${health.changed.rest} rest, ${health.changed.rpc} rpc`,
  );
} else {
  console.log("  endpoint probes skipped (--no-probe): registry values kept");
}
