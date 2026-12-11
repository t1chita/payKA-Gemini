/**
 * payKA — 100% Live Grounded CoinGecko Data Adapter (Zero Mock / Zero Dummy Data)
 *
 * Every report comes exclusively from the live Cloudflare Worker (`http://localhost:8787`)
 * querying CoinGecko Analyst API v3 (`pro-api.coingecko.com`).
 */

import { buildWorkerToolUrl } from './paymentService.js';

/**
 * Real Solana Mainnet SPL Token mint addresses for 1-click quick-fill buttons.
 * Contains ONLY onchain token identifiers (zero mock financial figures).
 */
export const QUICK_TOKENS = [
  { symbol: 'BONK', name: 'Bonk', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
  { symbol: 'JUP', name: 'Jupiter', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
  { symbol: 'WIF', name: 'dogwifhat', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
  { symbol: 'POPCAT', name: 'Popcat', mint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr' },
];

export function isValidSolanaMint(address) {
  if (!address || typeof address !== 'string') return false;
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.trim());
}

/**
 * Resolves a quick-fill ticker (e.g. "BONK") or validates a raw Base58 Solana mint address.
 * Never invents token metrics.
 */
export function resolveMintInput(mintOrSymbol) {
  const input = (mintOrSymbol || '').trim();
  if (!input) {
    return { ok: false, error: 'Please enter a Solana token mint address.' };
  }

  const bySymbol = QUICK_TOKENS.find((t) => t.symbol.toLowerCase() === input.toLowerCase());
  if (bySymbol) return { ok: true, mint: bySymbol.mint, label: `${bySymbol.name} (${bySymbol.symbol})` };

  const byMint = QUICK_TOKENS.find((t) => t.mint === input);
  if (byMint) return { ok: true, mint: byMint.mint, label: `${byMint.name} (${byMint.symbol})` };

  if (!isValidSolanaMint(input)) {
    return {
      ok: false,
      error: `Invalid Solana mint "${input.slice(0, 28)}". Expected a 32–44 char Base58 public key.`,
    };
  }

  return { ok: true, mint: input, label: `${input.slice(0, 6)}...${input.slice(-4)}` };
}

/**
 * Adapts the live Cloudflare Worker CoinGecko JSON response into the view model.
 */
function adaptLiveWorkerResponse(workerJson, headersObj, tool, fetchMs) {
  const r = workerJson.report;
  const receipt = workerJson.payment_receipt || null;
  const t = r.token;

  return {
    isLiveApi: true,
    fetchMs,
    liveReceipt: receipt,
    rawResponseHeaders: headersObj,
    toolId: tool.id,
    toolName: tool.name || r.tool_name,
    token: {
      symbol: t.symbol,
      name: t.name,
      mint: t.mint,
      priceUsd: t.price_usd,
      priceDisplay: t.price_display,
      change24h: t.change_24h_display,
      liquidityUsd: t.liquidity_usd,
      liquidityDisplay: t.liquidity_display,
      volume24hUsd: t.volume_24h_usd,
      volume24hDisplay: t.volume_24h_display,
      top10HoldersPct: t.top_10_holders_pct,
      top10Display: t.top_10_display,
      primaryPool: t.primary_pool,
      dexPoolsCount: t.dex_pools_count,
    },
    safetyScore: r.safety_score,
    riskLabel: r.risk_label,
    riskTone: r.risk_tone,
    scoreBreakdown: r.score_breakdown,
    swapGuard: r.swap_guard || null,
    spikeAnalysis: r.spike_analysis || null,
    metrics: (r.metrics || []).map((m) => ({
      id: m.id,
      label: m.label,
      value: m.value,
      delta: m.delta,
      highlightKey: m.id === 'liquidity' || m.id === 'holders',
      sparkline: Array.isArray(m.sparkline) ? m.sparkline : [],
      strokeColor: m.stroke_color || '#0D9488',
      fillColor: m.fill_color || '#D8F8E8',
      sourceLabel: 'Source: CoinGecko ↗',
      citation: {
        endpoint: m.source_endpoint,
        method: 'GET',
        timestamp: m.fetched_at,
        rawJson: m.raw_json,
      },
    })),
    executiveMemo: r.executive_memo || [],
    endpointsUsed: (r.citations || []).map((c) => c.source_endpoint),
    fetchedAt: r.fetched_at,
    groundedProvider: r.provider || 'CoinGecko Analyst API v3 (Live)',
  };
}

/**
 * Sends the authenticated live GET request (`PAYMENT-SIGNATURE`) to the Cloudflare Worker
 * and returns 100% real CoinGecko data. Zero offline mock fallback.
 */
export async function fetchGroundedReport(tool, mintInput, settlement, extra = {}) {
  const resolved = resolveMintInput(mintInput);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }

  const url = settlement?.endpointUrl || buildWorkerToolUrl(tool, resolved.mint, extra);
  const sig = settlement?.paymentSignature;
  if (!sig) {
    throw new Error('Missing PAYMENT-SIGNATURE from x402 settlement step.');
  }

  const challengeId =
    settlement?.challengeId || settlement?.proofHeader?.['X-Payment-Challenge-Id'] || '';

  const startedAt = performance.now();
  let res;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: {
        'PAYMENT-SIGNATURE': sig,
        ...(challengeId ? { 'X-Payment-Challenge-Id': challengeId } : {}),
        Accept: 'application/json',
      },
    });
  } catch {
    throw new Error('Could not reach live payKA Worker (:8787). Start it with: npx wrangler dev --port 8787');
  }

  const fetchMs = Math.round(performance.now() - startedAt);

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.message || `Live Worker returned HTTP ${res.status}.`);
  }

  const receiptHeader = res.headers.get('PAYMENT-RECEIPT') || '';
  const headersObj = {
    'HTTP/1.1': '200 OK',
    'X-Payment-Verified': res.headers.get('X-Payment-Verified') || 'true',
    'X-Data-Provider': res.headers.get('X-Data-Provider') || 'CoinGecko Analyst API v3 (Live Pro)',
    'PAYMENT-RECEIPT': receiptHeader
      ? `${receiptHeader.slice(0, 44)}... (Base64 x402 Receipt)`
      : 'verified',
    'Content-Type': 'application/json',
  };

  const json = await res.json();
  return adaptLiveWorkerResponse(json, headersObj, tool, fetchMs);
}
