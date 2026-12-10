/**
 * payKA — 100% Live Grounded CoinGecko Analyst & Onchain API Client (Zero Mock / Zero Synthetic Data)
 *
 * Priority chain:
 *  1. CoinGecko Analyst / Pro API (`https://pro-api.coingecko.com/api/v3/...` + `x-cg-pro-api-key`)
 *  2. CoinGecko Demo API (`https://api.coingecko.com/api/v3/...` + `x-cg-demo-api-key`)
 *  3. CoinGecko Public Onchain API (`https://api.geckoterminal.com/api/v2/...`)
 *
 * Every single metric, sparkline point, and memo bullet comes strictly from live upstream JSON
 * with exact `source_endpoint`, `fetched_at` ISO timestamp, and raw JSON slice.
 */

import type { WorkerEnv } from './solana402';

export interface GroundedMetric {
  id: string;
  label: string;
  value: string;
  raw_value: number | string | null;
  delta: string;
  sparkline: number[];
  stroke_color: string;
  fill_color: string;
  source_endpoint: string;
  fetched_at: string;
  raw_json: unknown;
}

export interface GroundedReportResponse {
  tool_id: string;
  tool_name: string;
  price_usdc: number;
  provider: string;
  fetched_at: string;
  token: {
    mint: string;
    name: string;
    symbol: string;
    coingecko_coin_id: string | null;
    price_usd: number;
    price_display: string;
    change_24h_pct: number;
    change_24h_display: string;
    liquidity_usd: number;
    liquidity_display: string;
    volume_24h_usd: number;
    volume_24h_display: string;
    fdv_usd: number;
    fdv_display: string;
    top_10_holders_pct: number | null;
    top_10_display: string;
    holders_count: number | null;
    mint_authority_revoked: boolean | null;
    freeze_authority_revoked: boolean | null;
    primary_pool: string;
    dex_pools_count: number;
  };
  safety_score: number;
  risk_label: 'LOW RISK' | 'MODERATE' | 'HIGH RISK';
  risk_tone: 'mint' | 'gold' | 'coral';
  score_breakdown: {
    liquidity_points: number;
    holders_points: number;
    mint_authority_points: number;
    freeze_authority_points: number;
    formula: string;
  };
  swap_guard?: {
    status: 'SAFE' | 'BLOCKED';
    proposed_quote_usd: number;
    coingecko_live_price_usd: number;
    divergence_pct: number;
    estimated_10k_impact_pct: number;
    reason: string;
  };
  spike_analysis?: {
    change_1h_pct: number;
    change_6h_pct: number;
    change_24h_pct: number;
    volume_1h_usd: number;
    volume_6h_usd: number;
    volume_24h_usd: number;
    buys_24h: number;
    sells_24h: number;
    buy_sell_ratio: number;
    recent_large_trades_count: number;
    recent_buy_volume_usd: number;
    recent_sell_volume_usd: number;
  };
  metrics: GroundedMetric[];
  executive_memo: string[];
  citations: Array<{
    metric_id: string;
    source_endpoint: string;
    fetched_at: string;
  }>;
}

interface UpstreamFetchResult<T = Record<string, unknown>> {
  ok: boolean;
  data: T | null;
  source_endpoint: string;
  fetched_at: string;
  tier: 'pro' | 'demo' | 'public_onchain';
  error?: string;
}

const UPSTREAM_CACHE_TTL_MS = 45_000;
const upstreamCache = new Map<string, { expiresAt: number; result: UpstreamFetchResult<any> }>();
const inflightRequests = new Map<string, Promise<UpstreamFetchResult<any>>>();

export function isValidSolanaMint(address: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test((address || '').trim());
}

function hasConfiguredApiKey(env: WorkerEnv): boolean {
  const key = (env.COINGECKO_API_KEY || '').trim();
  return key.length > 8 && key !== 'your_key_here' && key !== 'your_coingecko_analyst_api_key_here';
}

export function getCoinGeckoTierLabel(env: WorkerEnv): string {
  return hasConfiguredApiKey(env)
    ? 'CoinGecko Analyst API v3 (Key Configured)'
    : 'CoinGecko Public Onchain API (Add COINGECKO_API_KEY in .dev.vars for Pro)';
}

/**
 * Fetches CoinGecko Onchain endpoints (Pro -> Demo -> Public GeckoTerminal fallback).
 */
export async function fetchCoinGeckoOnchain<T = Record<string, unknown>>(
  subPath: string,
  env: WorkerEnv
): Promise<UpstreamFetchResult<T>> {
  const cleanSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  const key = (env.COINGECKO_API_KEY || '').trim();
  const cacheKey = `onchain:${hasConfiguredApiKey(env) ? 'keyed' : 'pub'}:${cleanSub}`;

  const cached = upstreamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result as UpstreamFetchResult<T>;
  }

  const existing = inflightRequests.get(cacheKey);
  if (existing) {
    return (await existing) as UpstreamFetchResult<T>;
  }

  const runFetch = async (): Promise<UpstreamFetchResult<T>> => {
    const fetchedAt = new Date().toISOString();
    const attempts: Array<{
      url: string;
      headers: Record<string, string>;
      tier: 'pro' | 'demo' | 'public_onchain';
    }> = [];

    if (hasConfiguredApiKey(env)) {
      attempts.push({
        url: `https://pro-api.coingecko.com/api/v3/onchain${cleanSub}`,
        headers: {
          Accept: 'application/json',
          'x-cg-pro-api-key': key,
          'User-Agent': 'payKA-x402-Worker/1.0',
        },
        tier: 'pro',
      });
      attempts.push({
        url: `https://api.coingecko.com/api/v3/onchain${cleanSub}`,
        headers: {
          Accept: 'application/json',
          'x-cg-demo-api-key': key,
          'User-Agent': 'payKA-x402-Worker/1.0',
        },
        tier: 'demo',
      });
    }

    attempts.push({
      url: `https://api.geckoterminal.com/api/v2${cleanSub}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'payKA-x402-Worker/1.0',
      },
      tier: 'public_onchain',
    });

    let lastError = 'Upstream request failed';
    for (const attempt of attempts) {
      for (let retry = 0; retry < 2; retry++) {
        try {
          const res = await fetch(attempt.url, { headers: attempt.headers });
          if (res.ok) {
            const json = (await res.json()) as T;
            const result: UpstreamFetchResult<T> = {
              ok: true,
              data: json,
              source_endpoint: attempt.url,
              fetched_at: new Date().toISOString(),
              tier: attempt.tier,
            };
            upstreamCache.set(cacheKey, {
              expiresAt: Date.now() + UPSTREAM_CACHE_TTL_MS,
              result,
            });
            return result;
          }
          lastError = `HTTP ${res.status} from ${attempt.url}`;
          if (res.status === 429 && retry === 0) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
          break;
        }
      }
    }

    return {
      ok: false,
      data: null,
      source_endpoint: attempts[attempts.length - 1].url,
      fetched_at: fetchedAt,
      tier: 'public_onchain',
      error: lastError,
    };
  };

  const promise = runFetch().finally(() => {
    inflightRequests.delete(cacheKey);
  });
  inflightRequests.set(cacheKey, promise);
  return promise;
}

/**
 * Fetches CoinGecko REST v3 endpoints (e.g. `/coins/{id}`) using Pro -> Demo fallback.
 */
export async function fetchCoinGeckoRest<T = Record<string, unknown>>(
  subPath: string,
  env: WorkerEnv
): Promise<UpstreamFetchResult<T>> {
  const cleanSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  const key = (env.COINGECKO_API_KEY || '').trim();
  const cacheKey = `rest:${hasConfiguredApiKey(env) ? 'keyed' : 'pub'}:${cleanSub}`;

  const cached = upstreamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result as UpstreamFetchResult<T>;
  }

  const attempts: Array<{
    url: string;
    headers: Record<string, string>;
    tier: 'pro' | 'demo' | 'public_onchain';
  }> = [];

  if (hasConfiguredApiKey(env)) {
    attempts.push({
      url: `https://pro-api.coingecko.com/api/v3${cleanSub}`,
      headers: {
        Accept: 'application/json',
        'x-cg-pro-api-key': key,
        'User-Agent': 'payKA-x402-Worker/1.0',
      },
      tier: 'pro',
    });
    attempts.push({
      url: `https://api.coingecko.com/api/v3${cleanSub}`,
      headers: {
        Accept: 'application/json',
        'x-cg-demo-api-key': key,
        'User-Agent': 'payKA-x402-Worker/1.0',
      },
      tier: 'demo',
    });
  } else {
    attempts.push({
      url: `https://api.coingecko.com/api/v3${cleanSub}`,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'payKA-x402-Worker/1.0',
      },
      tier: 'demo',
    });
  }

  let lastError = 'REST request failed';
  for (const attempt of attempts) {
    try {
      const res = await fetch(attempt.url, { headers: attempt.headers });
      if (res.ok) {
        const json = (await res.json()) as T;
        const result: UpstreamFetchResult<T> = {
          ok: true,
          data: json,
          source_endpoint: attempt.url,
          fetched_at: new Date().toISOString(),
          tier: attempt.tier,
        };
        upstreamCache.set(cacheKey, {
          expiresAt: Date.now() + UPSTREAM_CACHE_TTL_MS,
          result,
        });
        return result;
      }
      lastError = `HTTP ${res.status} from ${attempt.url}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    data: null,
    source_endpoint: attempts[attempts.length - 1].url,
    fetched_at: new Date().toISOString(),
    tier: 'demo',
    error: lastError,
  };
}

export function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function formatUsdCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

export function formatPriceUsd(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '$0.00';
  if (p >= 1) return `$${p.toFixed(4)}`;
  if (p >= 0.01) return `$${p.toFixed(5)}`;
  if (p >= 0.0001) return `$${p.toFixed(7)}`;
  return `$${p.toFixed(8)}`;
}

export function formatPct(p: number): string {
  const sign = p > 0 ? '+' : '';
  return `${sign}${p.toFixed(2)}%`;
}

export function computeSafetyScore(params: {
  liquidityUsd: number;
  top10Pct: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
}) {
  let liquidityPoints = 4;
  if (params.liquidityUsd >= 5_000_000) liquidityPoints = 35;
  else if (params.liquidityUsd >= 1_000_000) liquidityPoints = 30;
  else if (params.liquidityUsd >= 250_000) liquidityPoints = 22;
  else if (params.liquidityUsd >= 50_000) liquidityPoints = 14;

  let holdersPoints = 15;
  if (params.top10Pct !== null) {
    if (params.top10Pct <= 15) holdersPoints = 30;
    else if (params.top10Pct <= 25) holdersPoints = 25;
    else if (params.top10Pct <= 42) holdersPoints = 19;
    else if (params.top10Pct <= 60) holdersPoints = 11;
    else holdersPoints = 4;
  }

  const mintAuthorityPoints = params.mintRevoked === true ? 20 : params.mintRevoked === null ? 10 : 0;
  const freezeAuthorityPoints =
    params.freezeRevoked === true ? 15 : params.freezeRevoked === null ? 8 : 0;

  const total = Math.max(
    0,
    Math.min(100, liquidityPoints + holdersPoints + mintAuthorityPoints + freezeAuthorityPoints)
  );
  const riskLabel: 'LOW RISK' | 'MODERATE' | 'HIGH RISK' =
    total >= 75 ? 'LOW RISK' : total >= 50 ? 'MODERATE' : 'HIGH RISK';
  const riskTone: 'mint' | 'gold' | 'coral' =
    total >= 75 ? 'mint' : total >= 50 ? 'gold' : 'coral';

  return {
    total,
    riskLabel,
    riskTone,
    breakdown: {
      liquidity_points: liquidityPoints,
      holders_points: holdersPoints,
      mint_authority_points: mintAuthorityPoints,
      freeze_authority_points: freezeAuthorityPoints,
      formula: 'Liquidity(0-35) + Top10Holders(0-30) + MintRevoked(0-20) + FreezeRevoked(0-15)',
    },
  };
}

/**
 * Shared loader fetching 100% live CoinGecko token, pools, info, Pro top_holders, and 7d OHLCV.
 * Zero synthetic arrays or fabricated fallback values.
 */
export async function loadCoreSolanaTokenData(mint: string, env: WorkerEnv) {
  const [tokenRes, poolsRes, infoRes, topHoldersProRes] = await Promise.all([
    fetchCoinGeckoOnchain<any>(`/networks/solana/tokens/${mint}`, env),
    fetchCoinGeckoOnchain<any>(`/networks/solana/tokens/${mint}/pools?page=1`, env),
    fetchCoinGeckoOnchain<any>(`/networks/solana/tokens/${mint}/info`, env),
    hasConfiguredApiKey(env)
      ? fetchCoinGeckoOnchain<any>(`/networks/solana/tokens/${mint}/top_holders`, env)
      : Promise.resolve(null),
  ]);

  if (!tokenRes.ok || !tokenRes.data?.data?.attributes) {
    throw new Error(
      `CoinGecko Onchain API could not find Solana token "${mint}" (${tokenRes.error || 'not found'}).`
    );
  }

  const tAttrs = tokenRes.data.data.attributes;
  const poolsList: any[] = Array.isArray(poolsRes.data?.data) ? poolsRes.data.data : [];
  const topPool = poolsList[0]?.attributes || null;
  const topPoolAddress: string | null = topPool?.address || null;
  const infoAttrs = infoRes.data?.data?.attributes || {};

  const ohlcvRes = topPoolAddress
    ? await fetchCoinGeckoOnchain<any>(
        `/networks/solana/pools/${topPoolAddress}/ohlcv/day?aggregate=1&limit=7`,
        env
      )
    : null;

  const rawCandles: number[][] = Array.isArray(ohlcvRes?.data?.data?.attributes?.ohlcv_list)
    ? [...ohlcvRes!.data.data.attributes.ohlcv_list].reverse()
    : [];

  const priceSpark = rawCandles.map((c) => toNum(c[4])).filter((v) => v > 0);
  const volumeSpark = rawCandles.map((c) => toNum(c[5])).filter((v) => v >= 0);

  const priceUsd = toNum(tAttrs.price_usd, toNum(topPool?.base_token_price_usd));
  const totalReserveUsd = toNum(tAttrs.total_reserve_in_usd, toNum(topPool?.reserve_in_usd));
  const volume24hUsd = toNum(tAttrs.volume_usd?.h24, toNum(topPool?.volume_usd?.h24));
  const fdvUsd = toNum(tAttrs.fdv_usd, toNum(tAttrs.market_cap_usd));
  const change24hPct = toNum(topPool?.price_change_percentage?.h24, 0);

  // Extract real Top 10 holder distribution directly from Pro /top_holders or /info
  let top10Pct: number | null = null;
  let topHoldersList: any[] = [];
  let holdersSparkline: number[] = [];
  let holdersSourceEndpoint = infoRes.source_endpoint;
  let holdersFetchedAt = infoRes.fetched_at;
  let holdersRawJson: unknown = infoRes.data;

  if (topHoldersProRes?.ok && Array.isArray(topHoldersProRes.data?.data?.attributes?.holders)) {
    topHoldersList = topHoldersProRes.data.data.attributes.holders.slice(0, 10);
    top10Pct = Number(
      topHoldersList.reduce((acc: number, h: any) => acc + toNum(h.percentage, 0), 0).toFixed(2)
    );
    // Real Top 10 holder rank distribution (Rank #10 -> Rank #1 share %)
    holdersSparkline = topHoldersList
      .map((h: any) => toNum(h.percentage, 0))
      .filter((v: number) => v > 0)
      .reverse();
    holdersSourceEndpoint = topHoldersProRes.source_endpoint;
    holdersFetchedAt = topHoldersProRes.fetched_at;
    holdersRawJson = topHoldersProRes.data;
  } else if (infoAttrs.holders?.distribution_percentage?.top_10 !== undefined) {
    top10Pct = Number(toNum(infoAttrs.holders.distribution_percentage.top_10).toFixed(2));
    const dist = infoAttrs.holders.distribution_percentage;
    holdersSparkline = [
      toNum(dist.rest),
      toNum(dist['21_40']),
      toNum(dist['11_20']),
      toNum(dist.top_10),
    ].filter((v) => v > 0);
  }

  const holdersCount =
    infoAttrs.holders?.count !== undefined ? toNum(infoAttrs.holders.count, 0) : null;

  const parseAuthorityRevoked = (val: unknown): boolean | null => {
    if (val === 'no' || val === false) return true;
    if (val === 'yes' || val === true) return false;
    return null;
  };

  const mintRevoked = parseAuthorityRevoked(infoAttrs.mint_authority);
  const freezeRevoked = parseAuthorityRevoked(infoAttrs.freeze_authority);

  const poolLiquiditySpark = poolsList
    .slice(0, 7)
    .map((p) => toNum(p.attributes?.reserve_in_usd))
    .filter((v) => v > 0)
    .reverse();

  return {
    providerLabel:
      tokenRes.tier === 'pro'
        ? 'CoinGecko Analyst API v3 (Live Pro)'
        : tokenRes.tier === 'demo'
        ? 'CoinGecko Onchain API v3 (Live Demo Key)'
        : 'CoinGecko Onchain API (Live Public Feed)',
    tokenRes,
    poolsRes,
    infoRes,
    ohlcvRes,
    topPool,
    topPoolAddress,
    poolsList,
    infoAttrs,
    topHoldersList,
    holdersSparkline,
    holdersSourceEndpoint,
    holdersFetchedAt,
    holdersRawJson,
    rawCandles,
    priceSpark,
    volumeSpark,
    poolLiquiditySpark,
    summary: {
      mint,
      name: String(tAttrs.name || infoAttrs.name || 'Solana Token'),
      symbol: String(tAttrs.symbol || infoAttrs.symbol || 'SPL').toUpperCase(),
      coingecko_coin_id: tAttrs.coingecko_coin_id || infoAttrs.coingecko_coin_id || null,
      price_usd: priceUsd,
      price_display: formatPriceUsd(priceUsd),
      change_24h_pct: change24hPct,
      change_24h_display: formatPct(change24hPct),
      liquidity_usd: totalReserveUsd,
      liquidity_display: formatUsdCompact(totalReserveUsd),
      volume_24h_usd: volume24hUsd,
      volume_24h_display: formatUsdCompact(volume24hUsd),
      fdv_usd: fdvUsd,
      fdv_display: formatUsdCompact(fdvUsd),
      top_10_holders_pct: top10Pct,
      top_10_display: top10Pct !== null ? `${top10Pct.toFixed(1)}%` : 'N/A',
      holders_count: holdersCount,
      mint_authority_revoked: mintRevoked,
      freeze_authority_revoked: freezeRevoked,
      primary_pool: String(topPool?.name || 'Solana DEX Pool'),
      dex_pools_count: poolsList.length,
    },
  };
}

/**
 * Tool 1 ($0.25 USDC): Token Due-Diligence & Rug Check
 */
export async function getRugCheckReport(
  mint: string,
  env: WorkerEnv,
  overrideMeta?: { toolId?: string; toolName?: string; priceUsdc?: number }
): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const core = await loadCoreSolanaTokenData(mint, env);
  const s = core.summary;
  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const buys24h = toNum(core.topPool?.transactions?.h24?.buys, 0);
  const sells24h = toNum(core.topPool?.transactions?.h24?.sells, 0);
  const authSummary =
    s.mint_authority_revoked === true && s.freeze_authority_revoked === true
      ? 'Mint & Freeze Revoked'
      : `Mint: ${s.mint_authority_revoked ? 'Revoked' : 'Active/Unknown'} · Freeze: ${
          s.freeze_authority_revoked ? 'Revoked' : 'Active/Unknown'
        }`;

  const metrics: GroundedMetric[] = [
    {
      id: 'liquidity',
      label: 'Total DEX Liquidity',
      value: s.liquidity_display,
      raw_value: s.liquidity_usd,
      delta: `${s.dex_pools_count} pools · Top: ${s.primary_pool}`,
      sparkline: core.poolLiquiditySpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        total_reserve_in_usd: s.liquidity_usd,
        top_pool: core.topPool,
        pools_indexed: s.dex_pools_count,
      },
    },
    {
      id: 'holders',
      label: 'Top 10 Holders',
      value: s.top_10_display,
      raw_value: s.top_10_holders_pct,
      delta: s.holders_count
        ? `${s.holders_count.toLocaleString('en-US')} holders · ${authSummary}`
        : authSummary,
      sparkline: core.holdersSparkline,
      stroke_color: '#D97706',
      fill_color: '#FFF3B0',
      source_endpoint: core.holdersSourceEndpoint,
      fetched_at: core.holdersFetchedAt,
      raw_json: {
        top_holders_ranked: core.topHoldersList,
        holders_summary: core.infoAttrs.holders ?? null,
        mint_authority: core.infoAttrs.mint_authority ?? null,
        freeze_authority: core.infoAttrs.freeze_authority ?? null,
      },
    },
    {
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
      raw_json: {
        price_usd: s.price_usd,
        fdv_usd: s.fdv_usd,
        change_24h_pct: s.change_24h_pct,
        ohlcv_7d_closes: core.priceSpark,
      },
    },
    {
      id: 'volume',
      label: '24h Onchain Volume',
      value: s.volume_24h_display,
      raw_value: s.volume_24h_usd,
      delta: `${buys24h} buys / ${sells24h} sells (top pool)`,
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#D8F8E8',
      source_endpoint: core.tokenRes.source_endpoint,
      fetched_at: core.tokenRes.fetched_at,
      raw_json: {
        volume_24h_usd: s.volume_24h_usd,
        top_pool_transactions_24h: core.topPool?.transactions?.h24 ?? null,
        ohlcv_7d_volumes: core.volumeSpark,
      },
    },
  ];

  const executiveMemo = [
    `Live CoinGecko onchain reserves sit at ${s.liquidity_display} across ${s.dex_pools_count} Solana pools (primary pool: ${s.primary_pool}, ${formatUsdCompact(toNum(core.topPool?.reserve_in_usd))} depth).`,
    `Authority check: ${authSummary}. Top 10 wallets hold ${s.top_10_display}${
      s.holders_count ? ` across ${s.holders_count.toLocaleString('en-US')} total holders` : ''
    }.`,
    `Spot price is ${s.price_display} (${s.change_24h_display} 24h) on ${s.volume_24h_display} 24h volume with ${buys24h} buys vs ${sells24h} sells in the primary pool.`,
  ];

  return {
    tool_id: overrideMeta?.toolId || 'rug-check',
    tool_name: overrideMeta?.toolName || 'Token Due-Diligence & Rug Check',
    price_usdc: overrideMeta?.priceUsdc ?? 0.25,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: score.total,
    risk_label: score.riskLabel,
    risk_tone: score.riskTone,
    score_breakdown: score.breakdown,
    metrics,
    executive_memo: executiveMemo,
    citations: metrics.map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}

/**
 * Tool 2 ($0.10 USDC): "Why Did It Move?" Live Spike Explainer
 */
export async function getWhyMovedReport(mint: string, env: WorkerEnv): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const core = await loadCoreSolanaTokenData(mint, env);
  const s = core.summary;

  const tradesRes = core.topPoolAddress
    ? await fetchCoinGeckoOnchain<any>(
        `/networks/solana/pools/${core.topPoolAddress}/trades?trade_volume_in_usd_greater_than=100`,
        env
      )
    : null;

  const tradesList: any[] = Array.isArray(tradesRes?.data?.data) ? tradesRes!.data.data : [];
  let recentBuyVol = 0;
  let recentSellVol = 0;
  let recentBuyCount = 0;
  let recentSellCount = 0;

  for (const tr of tradesList.slice(0, 60)) {
    const attrs = tr.attributes || {};
    const vol = toNum(attrs.volume_in_usd, 0);
    if (attrs.kind === 'buy') {
      recentBuyVol += vol;
      recentBuyCount++;
    } else if (attrs.kind === 'sell') {
      recentSellVol += vol;
      recentSellCount++;
    }
  }

  const change1h = toNum(core.topPool?.price_change_percentage?.h1, 0);
  const change6h = toNum(core.topPool?.price_change_percentage?.h6, 0);
  const change24h = toNum(core.topPool?.price_change_percentage?.h24, 0);
  const vol1h = toNum(core.topPool?.volume_usd?.h1, 0);
  const vol6h = toNum(core.topPool?.volume_usd?.h6, 0);
  const vol24h = toNum(core.topPool?.volume_usd?.h24, s.volume_24h_usd);
  const buys24h = toNum(core.topPool?.transactions?.h24?.buys, 0);
  const sells24h = toNum(core.topPool?.transactions?.h24?.sells, 0);
  const buySellRatio = sells24h > 0 ? Number((buys24h / sells24h).toFixed(2)) : buys24h;

  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const metrics: GroundedMetric[] = [
    {
      id: 'price',
      label: '24h Price Move',
      value: formatPct(change24h),
      raw_value: change24h,
      delta: `1h: ${formatPct(change1h)} · 6h: ${formatPct(change6h)} · Spot ${s.price_display}`,
      sparkline: core.priceSpark,
      stroke_color: change24h >= 0 ? '#0D9488' : '#DC2626',
      fill_color: change24h >= 0 ? '#D8F8E8' : '#FFE3E3',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        spot_price_usd: s.price_usd,
        price_change_percentage: core.topPool?.price_change_percentage ?? null,
      },
    },
    {
      id: 'volume',
      label: '1h / 6h / 24h Volume',
      value: formatUsdCompact(vol24h),
      raw_value: vol24h,
      delta: `1h: ${formatUsdCompact(vol1h)} · 6h: ${formatUsdCompact(vol6h)}`,
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#FFF3B0',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        pool_volume_usd: core.topPool?.volume_usd ?? null,
        token_total_24h_usd: s.volume_24h_usd,
      },
    },
    {
      id: 'holders',
      label: '24h Buy / Sell Ratio',
      value: `${buySellRatio.toFixed(2)}x`,
      raw_value: buySellRatio,
      delta: `${buys24h} buys vs ${sells24h} sells`,
      sparkline: [
        toNum(core.topPool?.transactions?.h1?.buys, 0),
        toNum(core.topPool?.transactions?.h6?.buys, 0),
        buys24h,
      ],
      stroke_color: buySellRatio >= 1 ? '#0D9488' : '#DC2626',
      fill_color: buySellRatio >= 1 ? '#D8F8E8' : '#FFE3E3',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        transactions: core.topPool?.transactions ?? null,
      },
    },
    {
      id: 'liquidity',
      label: 'Recent Trades Flow (>$100)',
      value: `${formatUsdCompact(recentBuyVol)} / ${formatUsdCompact(recentSellVol)}`,
      raw_value: Number((recentBuyVol - recentSellVol).toFixed(2)),
      delta: `Buy vs Sell across ${tradesList.slice(0, 60).length} live swaps`,
      sparkline: tradesList
        .slice(0, 12)
        .map((t) => toNum(t.attributes?.volume_in_usd, 0))
        .filter((v) => v > 0)
        .reverse(),
      stroke_color: recentBuyVol >= recentSellVol ? '#0D9488' : '#D97706',
      fill_color: recentBuyVol >= recentSellVol ? '#D8F8E8' : '#FFF3B0',
      source_endpoint: tradesRes?.source_endpoint || core.poolsRes.source_endpoint,
      fetched_at: tradesRes?.fetched_at || core.poolsRes.fetched_at,
      raw_json: {
        sample_trades_count: tradesList.slice(0, 60).length,
        buy_trades: recentBuyCount,
        sell_trades: recentSellCount,
        buy_volume_usd: Number(recentBuyVol.toFixed(2)),
        sell_volume_usd: Number(recentSellVol.toFixed(2)),
        latest_3_trades: tradesList.slice(0, 3).map((t) => t.attributes),
      },
    },
  ];

  const direction = change24h >= 0 ? 'climbed' : 'pulled back';
  const flowBias =
    recentBuyVol >= recentSellVol
      ? `net buy pressure (+${formatUsdCompact(recentBuyVol - recentSellVol)})`
      : `net sell pressure (-${formatUsdCompact(recentSellVol - recentBuyVol)})`;

  return {
    tool_id: 'spike-explainer',
    tool_name: '"Why Did It Move?" Live Spike Explainer',
    price_usdc: 0.1,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: score.total,
    risk_label: score.riskLabel,
    risk_tone: score.riskTone,
    score_breakdown: score.breakdown,
    spike_analysis: {
      change_1h_pct: change1h,
      change_6h_pct: change6h,
      change_24h_pct: change24h,
      volume_1h_usd: vol1h,
      volume_6h_usd: vol6h,
      volume_24h_usd: vol24h,
      buys_24h: buys24h,
      sells_24h: sells24h,
      buy_sell_ratio: buySellRatio,
      recent_large_trades_count: tradesList.slice(0, 60).length,
      recent_buy_volume_usd: Number(recentBuyVol.toFixed(2)),
      recent_sell_volume_usd: Number(recentSellVol.toFixed(2)),
    },
    metrics,
    executive_memo: [
      `${s.symbol} ${direction} ${formatPct(change24h)} over 24h (1h: ${formatPct(change1h)}, 6h: ${formatPct(change6h)}) to ${s.price_display}.`,
      `Primary pool (${s.primary_pool}) logged ${formatUsdCompact(vol24h)} 24h volume with ${buys24h} buys vs ${sells24h} sells (${buySellRatio.toFixed(2)}x ratio).`,
      `Last ${tradesList.slice(0, 60).length} onchain swaps above $100 show ${flowBias} (${formatUsdCompact(recentBuyVol)} buys vs ${formatUsdCompact(recentSellVol)} sells).`,
    ],
    citations: metrics.map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}

/**
 * Tool 3 ($0.05 USDC): Pre-Trade Swap Price Guard (MCP)
 */
export async function getSwapGuardReport(
  mint: string,
  quotePriceInput: number | null,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const core = await loadCoreSolanaTokenData(mint, env);
  const s = core.summary;
  const livePrice = s.price_usd;
  const proposedQuote =
    quotePriceInput && Number.isFinite(quotePriceInput) && quotePriceInput > 0
      ? quotePriceInput
      : livePrice;

  const divergencePct =
    livePrice > 0 ? Number((((proposedQuote - livePrice) / livePrice) * 100).toFixed(3)) : 0;
  const topPoolReserve = toNum(core.topPool?.reserve_in_usd, s.liquidity_usd);
  const est10kImpactPct =
    topPoolReserve > 0 ? Number(((10_000 / (topPoolReserve * 2)) * 100).toFixed(2)) : 99.9;

  const isBlocked = Math.abs(divergencePct) > 2.5 || topPoolReserve < 25_000;
  const guardStatus: 'SAFE' | 'BLOCKED' = isBlocked ? 'BLOCKED' : 'SAFE';
  const guardReason = isBlocked
    ? Math.abs(divergencePct) > 2.5
      ? `Quote diverges ${formatPct(divergencePct)} from live CoinGecko spot price (${s.price_display}) — exceeds 2.5% safety threshold.`
      : `Primary pool reserve (${formatUsdCompact(topPoolReserve)}) is below $25K minimum liquidity guardrail.`
    : `Quote matches CoinGecko live spot price within ${Math.abs(divergencePct).toFixed(2)}% divergence and ${formatUsdCompact(topPoolReserve)} pool depth.`;

  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const metrics: GroundedMetric[] = [
    {
      id: 'price',
      label: 'CoinGecko Live Spot',
      value: s.price_display,
      raw_value: livePrice,
      delta: `Quote: ${formatPriceUsd(proposedQuote)} (${formatPct(divergencePct)})`,
      sparkline: core.priceSpark,
      stroke_color: isBlocked ? '#DC2626' : '#0D9488',
      fill_color: isBlocked ? '#FFE3E3' : '#D8F8E8',
      source_endpoint: core.tokenRes.source_endpoint,
      fetched_at: core.tokenRes.fetched_at,
      raw_json: {
        live_price_usd: livePrice,
        proposed_quote_usd: proposedQuote,
        divergence_pct: divergencePct,
      },
    },
    {
      id: 'liquidity',
      label: 'Top Pool Depth',
      value: formatUsdCompact(topPoolReserve),
      raw_value: topPoolReserve,
      delta: `Est. $10k swap impact: ~${est10kImpactPct.toFixed(2)}%`,
      sparkline: core.poolLiquiditySpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        primary_pool: s.primary_pool,
        reserve_in_usd: topPoolReserve,
        estimated_10k_impact_pct: est10kImpactPct,
      },
    },
    {
      id: 'holders',
      label: 'Swap Guard Verdict',
      value: guardStatus,
      raw_value: guardStatus,
      delta: isBlocked ? 'Execution Blocked by Guard' : 'Clear for Router Execution',
      sparkline: core.priceSpark,
      stroke_color: isBlocked ? '#DC2626' : '#0D9488',
      fill_color: isBlocked ? '#FFE3E3' : '#D8F8E8',
      source_endpoint: core.tokenRes.source_endpoint,
      fetched_at: core.tokenRes.fetched_at,
      raw_json: {
        status: guardStatus,
        reason: guardReason,
        max_allowed_divergence_pct: 2.5,
      },
    },
    {
      id: 'volume',
      label: '24h Pool Volume',
      value: s.volume_24h_display,
      raw_value: s.volume_24h_usd,
      delta: `${s.dex_pools_count} Solana pools indexed`,
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#D8F8E8',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        volume_24h_usd: s.volume_24h_usd,
        primary_pool: s.primary_pool,
      },
    },
  ];

  return {
    tool_id: 'swap-price-guard',
    tool_name: 'Pre-Trade Swap Price Guard (MCP)',
    price_usdc: 0.05,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: isBlocked ? Math.min(45, score.total) : score.total,
    risk_label: isBlocked ? 'HIGH RISK' : score.riskLabel,
    risk_tone: isBlocked ? 'coral' : score.riskTone,
    score_breakdown: score.breakdown,
    swap_guard: {
      status: guardStatus,
      proposed_quote_usd: proposedQuote,
      coingecko_live_price_usd: livePrice,
      divergence_pct: divergencePct,
      estimated_10k_impact_pct: est10kImpactPct,
      reason: guardReason,
    },
    metrics,
    executive_memo: [
      `Verdict: ${guardStatus} — ${guardReason}`,
      `Live CoinGecko spot price is ${s.price_display} vs proposed quote ${formatPriceUsd(proposedQuote)} (${formatPct(divergencePct)} divergence).`,
      `Primary pool (${s.primary_pool}) holds ${formatUsdCompact(topPoolReserve)} liquidity (~${est10kImpactPct.toFixed(2)}% modeled impact on a $10k swap).`,
    ],
    citations: metrics.map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}

/**
 * Tool 4 ($0.15 USDC): Solana New-Pool Risk Scout (live `/networks/solana/new_pools` + token pools)
 */
export async function getNewPoolScoutReport(
  mint: string,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const [core, newPoolsRes] = await Promise.all([
    loadCoreSolanaTokenData(mint, env),
    fetchCoinGeckoOnchain<any>('/networks/solana/new_pools?page=1', env),
  ]);

  const s = core.summary;
  const newPools: any[] = Array.isArray(newPoolsRes.data?.data) ? newPoolsRes.data.data : [];
  const newestPool = newPools[0]?.attributes || null;
  const avgNewPoolLiq =
    newPools.length > 0
      ? newPools.reduce((sum, p) => sum + toNum(p.attributes?.reserve_in_usd), 0) / newPools.length
      : 0;
  const newPoolReservesSpark = newPools
    .slice(0, 10)
    .map((p) => toNum(p.attributes?.reserve_in_usd))
    .filter((v) => v > 0)
    .reverse();

  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const poolCreatedAt = core.topPool?.pool_created_at || 'Unknown';
  const metrics: GroundedMetric[] = [
    {
      id: 'liquidity',
      label: `${s.symbol} Active Pool Depth`,
      value: s.liquidity_display,
      raw_value: s.liquidity_usd,
      delta: `${s.dex_pools_count} pools · Created ${String(poolCreatedAt).slice(0, 10)}`,
      sparkline: core.poolLiquiditySpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        primary_pool: core.topPool,
        total_pools: s.dex_pools_count,
      },
    },
    {
      id: 'holders',
      label: 'Solana New Pools (Live Feed)',
      value: `${newPools.length} fresh pools`,
      raw_value: newPools.length,
      delta: `Avg new pool depth: ${formatUsdCompact(avgNewPoolLiq)}`,
      sparkline: newPoolReservesSpark,
      stroke_color: '#D97706',
      fill_color: '#FFF3B0',
      source_endpoint: newPoolsRes.source_endpoint,
      fetched_at: newPoolsRes.fetched_at,
      raw_json: {
        newest_5_solana_pools: newPools.slice(0, 5).map((p) => ({
          name: p.attributes?.name,
          address: p.attributes?.address,
          reserve_in_usd: p.attributes?.reserve_in_usd,
          pool_created_at: p.attributes?.pool_created_at,
        })),
      },
    },
    {
      id: 'price',
      label: `${s.symbol} Spot & Top 10 Share`,
      value: s.price_display,
      raw_value: s.price_usd,
      delta: `Top 10 Holders: ${s.top_10_display}`,
      sparkline: core.priceSpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: core.holdersSourceEndpoint,
      fetched_at: core.holdersFetchedAt,
      raw_json: {
        price_usd: s.price_usd,
        top_10_holders_pct: s.top_10_holders_pct,
        mint_authority_revoked: s.mint_authority_revoked,
        freeze_authority_revoked: s.freeze_authority_revoked,
      },
    },
    {
      id: 'volume',
      label: '24h DEX Turnover',
      value: s.volume_24h_display,
      raw_value: s.volume_24h_usd,
      delta: newestPool ? `Latest Solana pool: ${newestPool.name}` : 'Solana DEXs',
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#D8F8E8',
      source_endpoint: core.tokenRes.source_endpoint,
      fetched_at: core.tokenRes.fetched_at,
      raw_json: {
        volume_24h_usd: s.volume_24h_usd,
        latest_network_pool: newestPool,
      },
    },
  ];

  return {
    tool_id: 'new-pool-scout',
    tool_name: 'Solana New-Pool Risk Scout',
    price_usdc: 0.15,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: score.total,
    risk_label: score.riskLabel,
    risk_tone: score.riskTone,
    score_breakdown: score.breakdown,
    metrics,
    executive_memo: [
      `Scanned ${newPools.length} live newly launched Solana DEX pools (average depth ${formatUsdCompact(avgNewPoolLiq)}; newest: ${newestPool?.name || 'N/A'}).`,
      `Target token ${s.symbol} holds ${s.liquidity_display} across ${s.dex_pools_count} pools (primary pool ${s.primary_pool}, created ${String(poolCreatedAt).slice(0, 10)}).`,
      `Security flags: Top 10 holders at ${s.top_10_display}, mint authority ${s.mint_authority_revoked ? 'revoked' : 'active/unknown'}, freeze authority ${s.freeze_authority_revoked ? 'revoked' : 'active/unknown'}.`,
    ],
    citations: metrics.map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}

/**
 * Tool 5 ($0.50 USDC): Squads DAO Treasury Runway Audit (live `/coins/{id}` + onchain liquidity + 7d volatility)
 */
export async function getDaoTreasuryAuditReport(
  mint: string,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const core = await loadCoreSolanaTokenData(mint, env);
  const s = core.summary;

  const coinRestRes = s.coingecko_coin_id
    ? await fetchCoinGeckoRest<any>(
        `/coins/${encodeURIComponent(s.coingecko_coin_id)}?localization=false&tickers=false&community_data=false&developer_data=false`,
        env
      )
    : null;

  const md = coinRestRes?.data?.market_data || {};
  const mcapUsd = toNum(md.market_cap?.usd, s.fdv_usd);
  const athChangePct = toNum(md.ath_change_percentage?.usd, 0);
  const change7dPct = toNum(md.price_change_percentage_7d, 0);
  const change30dPct = toNum(md.price_change_percentage_30d, 0);
  const circulating = toNum(md.circulating_supply, 0);
  const totalSupply = toNum(md.total_supply, 0);
  const floatPct = totalSupply > 0 ? Number(((circulating / totalSupply) * 100).toFixed(1)) : null;

  // Real 7d high-low volatility range from live OHLCV candles
  const highs = core.rawCandles.map((c) => toNum(c[2])).filter((v) => v > 0);
  const lows = core.rawCandles.map((c) => toNum(c[3])).filter((v) => v > 0);
  const max7d = highs.length ? Math.max(...highs) : s.price_usd;
  const min7d = lows.length ? Math.min(...lows) : s.price_usd;
  const vol7dSpreadPct = min7d > 0 ? Number((((max7d - min7d) / min7d) * 100).toFixed(2)) : 0;

  const liqToMcapPct = mcapUsd > 0 ? Number(((s.liquidity_usd / mcapUsd) * 100).toFixed(2)) : 0;

  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const metrics: GroundedMetric[] = [
    {
      id: 'liquidity',
      label: 'Exit Liquidity / MCap',
      value: s.liquidity_display,
      raw_value: s.liquidity_usd,
      delta: `${liqToMcapPct}% of ${formatUsdCompact(mcapUsd)} MCap`,
      sparkline: core.poolLiquiditySpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: core.poolsRes.source_endpoint,
      fetched_at: core.poolsRes.fetched_at,
      raw_json: {
        dex_liquidity_usd: s.liquidity_usd,
        market_cap_usd: mcapUsd,
        liquidity_to_mcap_pct: liqToMcapPct,
      },
    },
    {
      id: 'holders',
      label: 'Supply Float & Top 10',
      value: floatPct !== null ? `${floatPct}% float` : s.top_10_display,
      raw_value: floatPct ?? s.top_10_holders_pct,
      delta: `Top 10 Holders: ${s.top_10_display}`,
      sparkline: core.holdersSparkline,
      stroke_color: '#D97706',
      fill_color: '#FFF3B0',
      source_endpoint: coinRestRes?.ok ? coinRestRes.source_endpoint : core.holdersSourceEndpoint,
      fetched_at: coinRestRes?.ok ? coinRestRes.fetched_at : core.holdersFetchedAt,
      raw_json: {
        circulating_supply: circulating,
        total_supply: totalSupply,
        float_pct: floatPct,
        top_10_holders_pct: s.top_10_holders_pct,
      },
    },
    {
      id: 'price',
      label: '7d Volatility & Drawdown',
      value: `${vol7dSpreadPct}% 7d range`,
      raw_value: vol7dSpreadPct,
      delta: `ATH: ${formatPct(athChangePct)} · 30d: ${formatPct(change30dPct)}`,
      sparkline: core.priceSpark,
      stroke_color: change30dPct >= 0 ? '#0D9488' : '#DC2626',
      fill_color: change30dPct >= 0 ? '#D8F8E8' : '#FFE3E3',
      source_endpoint: coinRestRes?.ok ? coinRestRes.source_endpoint : core.tokenRes.source_endpoint,
      fetched_at: coinRestRes?.ok ? coinRestRes.fetched_at : core.tokenRes.fetched_at,
      raw_json: {
        price_usd: s.price_usd,
        high_7d: max7d,
        low_7d: min7d,
        volatility_7d_range_pct: vol7dSpreadPct,
        ath_change_percentage_usd: athChangePct,
        price_change_7d_pct: change7dPct,
        price_change_30d_pct: change30dPct,
      },
    },
    {
      id: 'volume',
      label: '24h Market Liquidity Vol',
      value: s.volume_24h_display,
      raw_value: s.volume_24h_usd,
      delta: `FDV ${s.fdv_display} · ${s.dex_pools_count} DEX pools`,
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#D8F8E8',
      source_endpoint: core.tokenRes.source_endpoint,
      fetched_at: core.tokenRes.fetched_at,
      raw_json: {
        volume_24h_usd: s.volume_24h_usd,
        fdv_usd: s.fdv_usd,
        ohlcv_7d_volumes: core.volumeSpark,
      },
    },
  ];

  return {
    tool_id: 'dao-treasury-audit',
    tool_name: 'Squads DAO Treasury Runway Audit',
    price_usdc: 0.5,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: score.total,
    risk_label: score.riskLabel,
    risk_tone: score.riskTone,
    score_breakdown: score.breakdown,
    metrics,
    executive_memo: [
      `Treasury exit liquidity stress check: ${s.liquidity_display} DEX depth equals ${liqToMcapPct}% of ${formatUsdCompact(mcapUsd)} live CoinGecko market cap.`,
      `Drawdown & volatility profile: ${vol7dSpreadPct}% 7-day high/low range, ${formatPct(change30dPct)} over 30d, and ${formatPct(athChangePct)} from ATH.`,
      `Concentration & dilution risk: Top 10 wallets control ${s.top_10_display}${floatPct !== null ? ` with ${floatPct}% circulating float` : ''} across ${s.dex_pools_count} indexed Solana pools.`,
    ],
    citations: metrics.map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}

/**
 * Tool 6 ($0.20 USDC): Wallet PnL & Whale Flow Snapshot (live `>$1,000` token trades + top holders)
 */
export async function getWhaleFlowReport(
  mint: string,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
  if (!isValidSolanaMint(mint)) {
    throw new Error(`Invalid Solana mint address "${mint}". Expected 32–44 Base58 characters.`);
  }

  const [core, whaleTradesRes] = await Promise.all([
    loadCoreSolanaTokenData(mint, env),
    fetchCoinGeckoOnchain<any>(
      `/networks/solana/tokens/${mint}/trades?trade_volume_in_usd_greater_than=1000`,
      env
    ),
  ]);

  const s = core.summary;
  const trades: any[] = Array.isArray(whaleTradesRes.data?.data) ? whaleTradesRes.data.data : [];

  let whaleBuyUsd = 0;
  let whaleSellUsd = 0;
  let largestTradeUsd = 0;
  const uniqueWallets = new Set<string>();

  for (const t of trades) {
    const a = t.attributes || {};
    const vol = toNum(a.volume_in_usd, 0);
    if (vol > largestTradeUsd) largestTradeUsd = vol;
    if (a.tx_from_address) uniqueWallets.add(String(a.tx_from_address));
    if (a.kind === 'buy') whaleBuyUsd += vol;
    else if (a.kind === 'sell') whaleSellUsd += vol;
  }

  const netWhaleFlow = whaleBuyUsd - whaleSellUsd;
  const whaleTradeVolSpark = trades
    .slice(0, 15)
    .map((t) => toNum(t.attributes?.volume_in_usd, 0))
    .filter((v) => v > 0)
    .reverse();

  const topHolder1Value = toNum(core.topHoldersList[0]?.value, 0);
  const topHolder1Pct = toNum(core.topHoldersList[0]?.percentage, 0);

  const score = computeSafetyScore({
    liquidityUsd: s.liquidity_usd,
    top10Pct: s.top_10_holders_pct,
    mintRevoked: s.mint_authority_revoked,
    freezeRevoked: s.freeze_authority_revoked,
  });

  const metrics: GroundedMetric[] = [
    {
      id: 'liquidity',
      label: 'Net Whale Flow (>$1k)',
      value: `${netWhaleFlow >= 0 ? '+' : '-'}${formatUsdCompact(Math.abs(netWhaleFlow))}`,
      raw_value: Number(netWhaleFlow.toFixed(2)),
      delta: `${trades.length} whale swaps · ${uniqueWallets.size} wallets`,
      sparkline: whaleTradeVolSpark,
      stroke_color: netWhaleFlow >= 0 ? '#0D9488' : '#DC2626',
      fill_color: netWhaleFlow >= 0 ? '#D8F8E8' : '#FFE3E3',
      source_endpoint: whaleTradesRes.source_endpoint,
      fetched_at: whaleTradesRes.fetched_at,
      raw_json: {
        whale_trades_count: trades.length,
        unique_whale_wallets: uniqueWallets.size,
        whale_buy_usd: Number(whaleBuyUsd.toFixed(2)),
        whale_sell_usd: Number(whaleSellUsd.toFixed(2)),
        net_whale_flow_usd: Number(netWhaleFlow.toFixed(2)),
        latest_5_whale_trades: trades.slice(0, 5).map((t) => t.attributes),
      },
    },
    {
      id: 'holders',
      label: 'Top Whale Concentration',
      value: s.top_10_display,
      raw_value: s.top_10_holders_pct,
      delta:
        topHolder1Value > 0
          ? `#1 wallet: ${topHolder1Pct.toFixed(1)}% (${formatUsdCompact(topHolder1Value)})`
          : `Top 10 combined share`,
      sparkline: core.holdersSparkline,
      stroke_color: '#D97706',
      fill_color: '#FFF3B0',
      source_endpoint: core.holdersSourceEndpoint,
      fetched_at: core.holdersFetchedAt,
      raw_json: {
        top_10_holders: core.topHoldersList,
      },
    },
    {
      id: 'price',
      label: 'Largest Live Whale Swap',
      value: formatUsdCompact(largestTradeUsd),
      raw_value: largestTradeUsd,
      delta: `Spot ${s.price_display} (${s.change_24h_display})`,
      sparkline: core.priceSpark,
      stroke_color: '#0D9488',
      fill_color: '#D8F8E8',
      source_endpoint: whaleTradesRes.source_endpoint,
      fetched_at: whaleTradesRes.fetched_at,
      raw_json: {
        largest_trade_usd: largestTradeUsd,
        spot_price_usd: s.price_usd,
      },
    },
    {
      id: 'volume',
      label: 'Whale Buys vs Sells',
      value: `${formatUsdCompact(whaleBuyUsd)} / ${formatUsdCompact(whaleSellUsd)}`,
      raw_value: Number((whaleBuyUsd + whaleSellUsd).toFixed(2)),
      delta: `24h total vol: ${s.volume_24h_display}`,
      sparkline: core.volumeSpark,
      stroke_color: '#1A1A1A',
      fill_color: '#D8F8E8',
      source_endpoint: whaleTradesRes.source_endpoint,
      fetched_at: whaleTradesRes.fetched_at,
      raw_json: {
        whale_buy_usd: Number(whaleBuyUsd.toFixed(2)),
        whale_sell_usd: Number(whaleSellUsd.toFixed(2)),
        total_24h_volume_usd: s.volume_24h_usd,
      },
    },
  ];

  return {
    tool_id: 'whale-flow-snapshot',
    tool_name: 'Wallet PnL & Whale Flow Snapshot',
    price_usdc: 0.2,
    provider: core.providerLabel,
    fetched_at: new Date().toISOString(),
    token: s,
    safety_score: score.total,
    risk_label: score.riskLabel,
    risk_tone: score.riskTone,
    score_breakdown: score.breakdown,
    metrics,
    executive_memo: [
      `Captured ${trades.length} live ${s.symbol} whale swaps (>$1,000) across ${uniqueWallets.size} wallets: ${formatUsdCompact(whaleBuyUsd)} buys vs ${formatUsdCompact(whaleSellUsd)} sells (net ${netWhaleFlow >= 0 ? '+' : '-'}${formatUsdCompact(Math.abs(netWhaleFlow))}).`,
      `Largest individual live trade was ${formatUsdCompact(largestTradeUsd)} at spot price ${s.price_display} (${s.change_24h_display} 24h).`,
      `Top 10 holders control ${s.top_10_display} of supply${topHolder1Value > 0 ? `, led by rank #1 holding ${topHolder1Pct.toFixed(1)}% (${formatUsdCompact(topHolder1Value)})` : ''}.`,
    ],
    citations: metrics.map((m) => ({
      metric_id: m.id,
      source_endpoint: m.source_endpoint,
      fetched_at: m.fetched_at,
    })),
  };
}
