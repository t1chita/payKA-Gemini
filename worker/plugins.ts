/**
 * payKA — Persistent KV Plugin Engine (`PAYKA_TOOLS`)
 *
 * Manages built-in CoinGecko tools AND custom Seller Studio endpoints persisted
 * in Cloudflare Workers KV (`PAYKA_TOOLS`) with an in-memory fallback map for
 * unbound local runs.
 *
 * Endpoints:
 *  - GET   /api/v1/plugins       -> Lists built-in + KV-stored custom plugins
 *  - POST  /api/v1/plugins       -> Creates/updates a Seller Studio plugin in KV
 *  - PATCH /api/v1/plugins/:slug -> Updates pause/resume state in KV
 *  - runCustomPluginReport()     -> Executes a custom plugin's selected live CoinGecko feeds
 */

import {
  GroundedMetric,
  GroundedReportResponse,
  loadCoreSolanaTokenData,
  fetchCoinGeckoOnchain,
  fetchCoinGeckoRest,
  computeSafetyScore,
  isValidSolanaMint,
  toNum,
  formatUsdCompact,
  formatPct,
} from './coingecko';
import {
  WorkerEnv,
  DEFAULT_SELLER_WALLET,
  jsonResponse,
  shortAddress,
} from './solana402';
import {
  isValidSolanaPublicKey,
  verifySolanaEd25519Signature,
} from './solanaTx';

export interface PaykaPluginRecord {
  id: string;
  slug: string;
  title: string;
  name: string;
  category: string;
  description: string;
  coingeckoFeeds: string[];
  endpoints: string[];
  prompt: string;
  priceUsdc: number;
  payoutWallet: string;
  ownerWallet?: string;
  sellerWallet: string;
  sellerName: string;
  badge: string;
  mcpReady: boolean;
  paused: boolean;
  ownedByUser: boolean;
  isCustomSellerTool: boolean;
  callsCount: number;
  createdAt: string;
}

const KV_INDEX_KEY = 'plugins:index';
const KV_PREFIX = 'plugin:';

// In-memory fallback map when running locally without a KV binding
const memoryPlugins = new Map<string, PaykaPluginRecord>();

const FEED_TO_ENDPOINT: Record<string, string> = {
  'cg-token-info': '/onchain/networks/solana/tokens/{mint}/top_holders',
  'cg-pools': '/onchain/networks/solana/tokens/{mint}/pools?page=1',
  'cg-ohlcv': '/onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=7',
  'cg-markets': '/coins/{coingecko_coin_id}',
  'cg-new-pools': '/onchain/networks/solana/new_pools?page=1',
  'cg-simple-price': '/onchain/networks/solana/tokens/{mint}',
};

export const BUILTIN_PLUGINS: PaykaPluginRecord[] = [
  {
    id: 'rug-check',
    slug: 'sol-rug-check',
    title: 'Token Due-Diligence & Rug Check',
    name: 'Token Due-Diligence & Rug Check',
    category: 'Safety & Rug Check',
    description:
      'Live Solana SPL safety score (0–100), DEX pool liquidity depth, Top 10 holder concentration, and mint/freeze authority verification via CoinGecko Analyst API.',
    coingeckoFeeds: ['cg-token-info', 'cg-pools', 'cg-ohlcv', 'cg-simple-price'],
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/tokens/{mint}/top_holders',
      '/onchain/networks/solana/tokens/{mint}/info',
    ],
    prompt: 'Compute grounded 0–100 safety score from live liquidity, Top 10 holders, and mint/freeze authority flags.',
    priceUsdc: 0.25,
    payoutWallet: DEFAULT_SELLER_WALLET,
    sellerWallet: shortAddress(DEFAULT_SELLER_WALLET),
    sellerName: 'payKA Core',
    badge: 'Rug Check',
    mcpReady: true,
    paused: false,
    ownedByUser: true,
    isCustomSellerTool: false,
    callsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'spike-explainer',
    slug: 'why-did-it-move',
    title: '"Why Did It Move?" Live Spike Explainer',
    name: '"Why Did It Move?" Live Spike Explainer',
    category: 'Price & Trading',
    description:
      'Explains why a Solana token moved using live CoinGecko 1h/6h/24h price changes, pool volume deltas, 24h buy/sell ratios, and recent >$100 DEX swaps.',
    coingeckoFeeds: ['cg-pools', 'cg-ohlcv'],
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/pools/{pool}/trades',
      '/onchain/networks/solana/pools/{pool}/ohlcv/day',
    ],
    prompt: 'Analyze live 1h/6h/24h volume acceleration and DEX swap buy/sell pressure.',
    priceUsdc: 0.1,
    payoutWallet: DEFAULT_SELLER_WALLET,
    sellerWallet: shortAddress(DEFAULT_SELLER_WALLET),
    sellerName: 'payKA Core',
    badge: 'Spike Analysis',
    mcpReady: true,
    paused: false,
    ownedByUser: true,
    isCustomSellerTool: false,
    callsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'swap-price-guard',
    slug: 'pre-trade-swap-guard',
    title: 'Pre-Trade Swap Price Guard (MCP)',
    name: 'Pre-Trade Swap Price Guard (MCP)',
    category: 'Price & Trading',
    description:
      'Built for AI trading agents over MCP: validates a proposed DEX swap quotePrice against live CoinGecko spot price and top pool liquidity, returning SAFE or BLOCKED.',
    coingeckoFeeds: ['cg-simple-price', 'cg-pools'],
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
    ],
    prompt: 'Compare quotePrice vs live CoinGecko spot price and block swaps exceeding 2.5% divergence.',
    priceUsdc: 0.05,
    payoutWallet: DEFAULT_SELLER_WALLET,
    sellerWallet: shortAddress(DEFAULT_SELLER_WALLET),
    sellerName: 'payKA Core',
    badge: 'AI Agent MCP',
    mcpReady: true,
    paused: false,
    ownedByUser: true,
    isCustomSellerTool: false,
    callsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'new-pool-scout',
    slug: 'solana-new-pool-scout',
    title: 'Solana New-Pool Risk Scout',
    name: 'Solana New-Pool Risk Scout',
    category: 'Safety & Rug Check',
    description:
      'Scans live newly launched Solana DEX pools via CoinGecko /new_pools alongside target token pool age, reserve depth, and authority flags.',
    coingeckoFeeds: ['cg-new-pools', 'cg-pools', 'cg-token-info'],
    endpoints: [
      '/onchain/networks/solana/new_pools?page=1',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/tokens/{mint}/info',
    ],
    prompt: 'Audit newly launched Solana DEX pools and benchmark target token pool maturity.',
    priceUsdc: 0.15,
    payoutWallet: DEFAULT_SELLER_WALLET,
    sellerWallet: shortAddress(DEFAULT_SELLER_WALLET),
    sellerName: 'payKA Core',
    badge: 'Live New Pools',
    mcpReady: true,
    paused: false,
    ownedByUser: false,
    isCustomSellerTool: false,
    callsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'dao-treasury-audit',
    slug: 'squads-dao-treasury-audit',
    title: 'Squads DAO Treasury Runway Audit',
    name: 'Squads DAO Treasury Runway Audit',
    category: 'DAO & Whales',
    description:
      'Live treasury exit-liquidity and drawdown stress test using CoinGecko market cap, ATH drawdown, 30d performance, circulating float, and 7-day OHLCV range.',
    coingeckoFeeds: ['cg-markets', 'cg-pools', 'cg-ohlcv'],
    endpoints: [
      '/coins/{coingecko_coin_id}',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/pools/{pool}/ohlcv/day',
    ],
    prompt: 'Stress-test DAO treasury exit liquidity against live market cap and 7d volatility.',
    priceUsdc: 0.5,
    payoutWallet: DEFAULT_SELLER_WALLET,
    sellerWallet: shortAddress(DEFAULT_SELLER_WALLET),
    sellerName: 'payKA Core',
    badge: 'Deep Audit',
    mcpReady: false,
    paused: false,
    ownedByUser: false,
    isCustomSellerTool: false,
    callsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'whale-flow-snapshot',
    slug: 'wallet-pnl-whale-flow',
    title: 'Wallet PnL & Whale Flow Snapshot',
    name: 'Wallet PnL & Whale Flow Snapshot',
    category: 'DAO & Whales',
    description:
      'Aggregates live >$1,000 Solana DEX whale swaps (buy vs sell USD flow, unique wallets, largest live trade) and ranked Top 10 holder balances.',
    coingeckoFeeds: ['cg-token-info', 'cg-pools'],
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}/trades?trade_volume_in_usd_greater_than=1000',
      '/onchain/networks/solana/tokens/{mint}/top_holders',
    ],
    prompt: 'Track live whale swap inflows/outflows and Top 10 wallet balances.',
    priceUsdc: 0.2,
    payoutWallet: DEFAULT_SELLER_WALLET,
    sellerWallet: shortAddress(DEFAULT_SELLER_WALLET),
    sellerName: 'payKA Core',
    badge: 'Live Whale Flow',
    mcpReady: true,
    paused: false,
    ownedByUser: false,
    isCustomSellerTool: false,
    callsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
];

export function normalizeSlug(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export async function listCustomPlugins(env: WorkerEnv): Promise<PaykaPluginRecord[]> {
  if (env.PAYKA_TOOLS) {
    try {
      const slugs = (await env.PAYKA_TOOLS.get<string[]>(KV_INDEX_KEY, 'json')) || [];
      if (!slugs.length) return [];
      const records = await Promise.all(
        slugs.map((slug) => env.PAYKA_TOOLS!.get<PaykaPluginRecord>(`${KV_PREFIX}${slug}`, 'json'))
      );
      return records.filter((r): r is PaykaPluginRecord => Boolean(r));
    } catch {
      return Array.from(memoryPlugins.values());
    }
  }
  return Array.from(memoryPlugins.values());
}

export async function getCustomPluginBySlug(
  slug: string,
  env: WorkerEnv
): Promise<PaykaPluginRecord | null> {
  const clean = normalizeSlug(slug);
  if (!clean) return null;
  if (env.PAYKA_TOOLS) {
    try {
      const rec = await env.PAYKA_TOOLS.get<PaykaPluginRecord>(`${KV_PREFIX}${clean}`, 'json');
      if (rec) return rec;
    } catch {
      // fall through
    }
  }
  return memoryPlugins.get(clean) || null;
}

export async function getPluginBySlug(
  slug: string,
  env: WorkerEnv
): Promise<PaykaPluginRecord | null> {
  const custom = await getCustomPluginBySlug(slug, env);
  if (custom) return custom;
  const clean = normalizeSlug(slug);
  return BUILTIN_PLUGINS.find((p) => p.slug === clean || p.id === clean) || null;
}

export async function saveCustomPlugin(
  record: PaykaPluginRecord,
  env: WorkerEnv
): Promise<PaykaPluginRecord> {
  memoryPlugins.set(record.slug, record);

  if (env.PAYKA_TOOLS) {
    await env.PAYKA_TOOLS.put(`${KV_PREFIX}${record.slug}`, JSON.stringify(record));
    const existingSlugs = (await env.PAYKA_TOOLS.get<string[]>(KV_INDEX_KEY, 'json')) || [];
    const nextSlugs = [record.slug, ...existingSlugs.filter((s) => s !== record.slug)];
    await env.PAYKA_TOOLS.put(KV_INDEX_KEY, JSON.stringify(nextSlugs));
  }

  return record;
}

export async function incrementPluginCalls(slug: string, env: WorkerEnv): Promise<void> {
  const custom = await getCustomPluginBySlug(slug, env);
  if (!custom) return;
  custom.callsCount = (custom.callsCount || 0) + 1;
  await saveCustomPlugin(custom, env);
}

/**
 * GET /api/v1/plugins — Returns KV-stored custom plugins + built-in CoinGecko tools.
 */
export async function handleListPlugins(env: WorkerEnv): Promise<Response> {
  const custom = await listCustomPlugins(env);
  return jsonResponse({
    ok: true,
    storage: env.PAYKA_TOOLS ? 'cloudflare_kv' : 'memory_fallback',
    builtin_count: BUILTIN_PLUGINS.length,
    custom_count: custom.length,
    plugins: [...custom, ...BUILTIN_PLUGINS],
  });
}

/**
 * POST /api/v1/plugins — Persists a new Seller Studio plugin into PAYKA_TOOLS KV.
 *
 * Security Guarantees (P0-2, P0-6, P1-16):
 *  - Rejects existing slugs with HTTP 409 (no silent overwrites or payout hijacking).
 *  - Strictly validates `payoutWallet` as a 32-byte Base58 Solana public key.
 *  - Bounds field lengths and stores immutable `ownerWallet` for signed PATCH auth.
 */
export async function handleCreatePlugin(request: Request, env: WorkerEnv): Promise<Response> {
  let body: Record<string, any>;
  try {
    body = (await request.json()) as Record<string, any>;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Expected valid JSON body.' }, 400);
  }

  const title = String(body.title || body.name || '').trim().slice(0, 64);
  if (!title || title.length < 2) {
    return jsonResponse({ error: 'invalid_title', message: 'Plugin title is required (2-64 chars).' }, 400);
  }

  const slug = normalizeSlug(body.slug || title).slice(0, 48);
  if (!slug || slug.length < 2) {
    return jsonResponse({ error: 'invalid_slug', message: 'Provide a valid URL slug (2-48 letters, numbers, hyphens).' }, 400);
  }

  if (BUILTIN_PLUGINS.some((p) => p.slug === slug || p.id === slug)) {
    return jsonResponse(
      { error: 'slug_reserved', message: `Slug "${slug}" is reserved by a built-in payKA tool. Choose a custom slug.` },
      409
    );
  }

  // P0-2: Reject overwrite of an existing custom plugin slug
  const existing = await getCustomPluginBySlug(slug, env);
  if (existing) {
    return jsonResponse(
      {
        error: 'slug_already_exists',
        message: `Slug "${slug}" is already registered by another creator. Choose a different slug.`,
      },
      409
    );
  }

  const priceUsdc = Number(Number(body.priceUsdc ?? body.price_usdc ?? 0.25).toFixed(2));
  if (!Number.isFinite(priceUsdc) || priceUsdc < 0.05 || priceUsdc > 2.0) {
    return jsonResponse(
      { error: 'invalid_price', message: 'priceUsdc must be between $0.05 and $2.00 USDC.' },
      400
    );
  }

  // P0-6: Strictly validate payoutWallet as a real 32-byte Base58 Solana public key (no placeholders)
  const payoutWallet = String(body.payoutWallet || '').trim();
  if (!isValidSolanaPublicKey(payoutWallet)) {
    return jsonResponse(
      {
        error: 'invalid_payout_wallet',
        message:
          'A valid full 32-byte Base58 Solana payoutWallet public key is required (truncated placeholders like "7xKX...9mPq" are rejected).',
      },
      400
    );
  }

  const allowedFeedIds = new Set(Object.keys(FEED_TO_ENDPOINT));
  const rawFeeds: string[] = (
    Array.isArray(body.coingeckoFeeds)
      ? body.coingeckoFeeds.map(String)
      : ['cg-token-info', 'cg-pools']
  )
    .filter((f) => allowedFeedIds.has(f))
    .slice(0, 6);

  const effectiveFeeds = rawFeeds.length > 0 ? rawFeeds : ['cg-token-info', 'cg-pools'];
  const endpoints = effectiveFeeds.map((f) => FEED_TO_ENDPOINT[f]);
  const origin = (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/+$/, '');

  const record: PaykaPluginRecord = {
    id: `kv_${slug}`,
    slug,
    title,
    name: title,
    category: String(body.category || 'Community Built').trim().slice(0, 40),
    description:
      String(body.description || '').trim().slice(0, 280) ||
      `Custom CoinGecko Analyst API check (${effectiveFeeds.length} live feeds) published via payKA Seller Studio.`,
    coingeckoFeeds: effectiveFeeds,
    endpoints,
    prompt: String(body.prompt || '').trim().slice(0, 1500),
    priceUsdc,
    payoutWallet,
    ownerWallet: payoutWallet,
    sellerWallet: shortAddress(payoutWallet),
    sellerName: 'Indie Builder (KV)',
    badge: 'KV Live Plugin',
    mcpReady: true,
    paused: false,
    ownedByUser: false,
    isCustomSellerTool: true,
    callsCount: 0,
    createdAt: new Date().toISOString(),
  };

  await saveCustomPlugin(record, env);

  return jsonResponse(
    {
      ok: true,
      storage: env.PAYKA_TOOLS ? 'cloudflare_kv' : 'memory_fallback',
      plugin: record,
      endpoints: {
        run_url: `${origin}/api/v1/run/${record.slug}?mint=<SOLANA_MINT>`,
        blink_url: `solana-action:${origin}/api/actions/${record.slug}`,
        share_url: `${origin}/blink/${record.slug}`,
        mcp_tool_name: `payka_plugin_${record.slug.replace(/-/g, '_')}`,
      },
    },
    201
  );
}

/**
 * PATCH /api/v1/plugins/:slug — Owner-authenticated pause/resume toggle (Ed25519 signature required).
 *
 * Canonical message signed by the plugin's ownerWallet:
 *   `payKA-plugin-patch:${slug}:${Boolean(paused)}:${timestamp}`
 */
export async function handlePatchPlugin(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const existing = await getCustomPluginBySlug(slug, env);
  if (!existing) {
    return jsonResponse({ error: 'not_found', message: `Custom plugin "${slug}" not found in KV.` }, 404);
  }
  let body: Record<string, any> = {};
  try {
    body = (await request.json()) as Record<string, any>;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Expected valid JSON body.' }, 400);
  }

  if (typeof body.paused !== 'boolean') {
    return jsonResponse({ error: 'invalid_patch', message: 'Boolean field "paused" is required.' }, 400);
  }

  const signer = String(body.signer || '').trim();
  const signature = String(body.signature || '').trim();
  const timestamp = Number(body.timestamp);

  if (!signer || !signature || !Number.isFinite(timestamp)) {
    return jsonResponse(
      {
        error: 'owner_signature_required',
        message:
          'PATCH requires owner Ed25519 wallet authentication: { paused, signer, timestamp, signature } signing "payKA-plugin-patch:<slug>:<paused>:<timestamp>".',
      },
      401
    );
  }

  if (Math.abs(Date.now() - timestamp) > 300_000) {
    return jsonResponse(
      { error: 'signature_expired', message: 'Signed PATCH timestamp is outside the 5-minute validity window.' },
      401
    );
  }

  const ownerWallet = (existing.ownerWallet || existing.payoutWallet || '').trim();
  if (!isValidSolanaPublicKey(ownerWallet) || signer !== ownerWallet) {
    return jsonResponse(
      {
        error: 'forbidden_not_owner',
        message: `Signer ${shortAddress(signer)} does not match plugin owner wallet ${shortAddress(ownerWallet)}.`,
      },
      403
    );
  }

  const canonicalMessage = `payKA-plugin-patch:${existing.slug}:${String(body.paused)}:${String(timestamp)}`;
  const validSig = await verifySolanaEd25519Signature({
    publicKeyBase58: signer,
    message: canonicalMessage,
    signature,
  });

  if (!validSig) {
    return jsonResponse(
      { error: 'invalid_owner_signature', message: 'Ed25519 owner signature verification failed.' },
      401
    );
  }

  existing.paused = body.paused;
  await saveCustomPlugin(existing, env);
  return jsonResponse({ ok: true, plugin: existing });
}

/**
 * Executes any KV-stored custom plugin by querying the seller's selected live CoinGecko endpoints.
 */
export async function runCustomPluginReport(
  plugin: PaykaPluginRecord,
  mint: string,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const feeds = new Set(plugin.coingeckoFeeds || []);
  const wantNewPools = feeds.has('cg-new-pools') || plugin.endpoints.some((e) => e.includes('new_pools'));
  const wantMarkets = feeds.has('cg-markets') || plugin.endpoints.some((e) => e.includes('/coins/'));

  const core = await loadCoreSolanaTokenData(mint, env);
  const s = core.summary;

  const [newPoolsRes, restCoinRes] = await Promise.all([
    wantNewPools ? fetchCoinGeckoOnchain<any>('/networks/solana/new_pools?page=1', env) : Promise.resolve(null),
    wantMarkets && s.coingecko_coin_id
      ? fetchCoinGeckoRest<any>(
          `/coins/${encodeURIComponent(s.coingecko_coin_id)}?localization=false&tickers=false&community_data=false&developer_data=false`,
          env
        )
      : Promise.resolve(null),
  ]);

  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const metrics: GroundedMetric[] = [];

  // Feed 1: Pools / Liquidity
  if (feeds.has('cg-pools') || metrics.length < 4) {
    metrics.push({
      id: 'liquidity',
      label: 'Live DEX Pool Liquidity',
      value: s.liquidity_display,
      raw_value: s.liquidity_usd,
      delta: `${s.dex_pools_count} pools · Top: ${s.primary_pool}`,
      sparkline: core.poolLiquiditySpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: { total_reserve_in_usd: s.liquidity_usd, top_pool: core.topPool },
    });
  }

  // Feed 2: Top 10 Holders & Authority
  if (feeds.has('cg-token-info') || metrics.length < 4) {
    metrics.push({
      id: 'holders',
      label: 'Top 10 Holders & Security',
      value: s.top_10_display,
      raw_value: s.top_10_holders_pct,
      delta: `Mint: ${s.mint_authority_revoked ? 'Revoked' : 'Check'} · Freeze: ${
        s.freeze_authority_revoked ? 'Revoked' : 'Check'
      }`,
      sparkline: core.holdersSparkline,
      stroke_color: '#D97706',
      fill_color: '#FFF3B0',
      source_endpoint: core.holdersSourceEndpoint,
      fetched_at: core.holdersFetchedAt,
      raw_json: {
        top_holders_ranked: core.topHoldersList,
        mint_authority: core.infoAttrs.mint_authority ?? null,
        freeze_authority: core.infoAttrs.freeze_authority ?? null,
      },
    });
  }

  // Feed 3: Spot Price & 7d OHLCV (or Market Cap if cg-markets chosen)
  if (restCoinRes?.ok && restCoinRes.data?.market_data) {
    const md = restCoinRes.data.market_data;
    const mcap = toNum(md.market_cap?.usd, s.fdv_usd);
    const ch30d = toNum(md.price_change_percentage_30d, 0);
    metrics.push({
      id: 'price',
      label: `${s.symbol} Market Cap & Price`,
      value: formatUsdCompact(mcap),
      raw_value: mcap,
      delta: `Spot ${s.price_display} · 30d: ${formatPct(ch30d)}`,
      sparkline: core.priceSpark,
      stroke_color: ch30d >= 0 ? '#0D9488' : '#DC2626',
      fill_color: ch30d >= 0 ? '#D8F8E8' : '#FFE3E3',
      source_endpoint: restCoinRes.source_endpoint,
      fetched_at: restCoinRes.fetched_at,
      raw_json: { market_cap_usd: mcap, price_usd: s.price_usd, price_change_30d: ch30d },
    });
  } else {
    metrics.push({
      id: 'price',
      label: `${s.symbol} Spot Price (7d)`,
      value: s.price_display,
      raw_value: s.price_usd,
      delta: `${s.change_24h_display} (24h) · FDV ${s.fdv_display}`,
      sparkline: core.priceSpark,
      stroke_color: s.change_24h_pct >= 0 ? '#0D9488' : '#DC2626',
      fill_color: s.change_24h_pct >= 0 ? '#D8F8E8' : '#FFE3E3',
      source_endpoint: core.ohlcvRes?.source_endpoint || core.tokenRes.source_endpoint,
      fetched_at: core.ohlcvRes?.fetched_at || core.tokenRes.fetched_at,
      raw_json: { price_usd: s.price_usd, fdv_usd: s.fdv_usd, ohlcv_7d_closes: core.priceSpark },
    });
  }

  // Feed 4: New Pools Scanner OR 24h Volume
  if (newPoolsRes?.ok && Array.isArray(newPoolsRes.data?.data)) {
    const list = newPoolsRes.data.data;
    const avgLiq =
      list.length > 0
        ? list.reduce((sum: number, p: any) => sum + toNum(p.attributes?.reserve_in_usd), 0) / list.length
        : 0;
    metrics.push({
      id: 'volume',
      label: 'Solana New Pools Feed',
      value: `${list.length} fresh pools`,
      raw_value: list.length,
      delta: `Avg depth ${formatUsdCompact(avgLiq)} · Vol ${s.volume_24h_display}`,
      sparkline: list
        .slice(0, 10)
        .map((p: any) => toNum(p.attributes?.reserve_in_usd))
        .filter((v: number) => v > 0)
        .reverse(),
      stroke_color: '#1A1A1A',
      fill_color: '#FFF3B0',
      source_endpoint: newPoolsRes.source_endpoint,
      fetched_at: newPoolsRes.fetched_at,
      raw_json: { newest_pools_count: list.length, latest: list[0]?.attributes || null },
    });
  } else {
    metrics.push({
      id: 'volume',
      label: '24h Onchain Volume',
      value: s.volume_24h_display,
      raw_value: s.volume_24h_usd,
      delta: `FDV ${s.fdv_display} · ${s.dex_pools_count} pools`,
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#D8F8E8',
      source_endpoint: core.tokenRes.source_endpoint,
      fetched_at: core.tokenRes.fetched_at,
      raw_json: { volume_24h_usd: s.volume_24h_usd, ohlcv_7d_volumes: core.volumeSpark },
    });
  }

  const executiveMemo = [
    `Custom KV plugin "${plugin.title}" executed live CoinGecko Pro query on ${s.name} (${s.symbol}): ${s.liquidity_display} DEX liquidity, ${s.price_display} spot (${s.change_24h_display} 24h), and ${s.top_10_display} Top 10 holder share.`,
    `Non-custodial x402 split settled 95% ($${(plugin.priceUsdc * 0.95).toFixed(4)} USDC) directly to seller wallet ${plugin.sellerWallet}.`,
    plugin.prompt
      ? `Seller Grounded Rule: "${plugin.prompt.slice(0, 180)}${plugin.prompt.length > 180 ? '...' : ''}"`
      : `Safety Score computed deterministically at ${score.total}/100 (${score.riskLabel}) across ${metrics.length} live CoinGecko citations.`,
  ];

  await incrementPluginCalls(plugin.slug, env);

  return {
    tool_id: plugin.id,
    tool_name: plugin.title,
    price_usdc: plugin.priceUsdc,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: score.total,
    risk_label: score.riskLabel,
    risk_tone: score.riskTone,
    score_breakdown: score.breakdown,
    metrics: metrics.slice(0, 4),
    executive_memo: executiveMemo,
    citations: metrics.slice(0, 4).map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}
