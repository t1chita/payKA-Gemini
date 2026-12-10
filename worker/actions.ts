/**
 * payKA — Dynamic Solana Actions / Blinks Specification Endpoints
 *
 * Implements:
 *  - GET  /actions.json
 *  - GET  /api/actions/:slug (supports built-in `rug-check` AND any KV custom plugin!)
 *  - POST /api/actions/:slug
 */

import { getRugCheckReport } from './coingecko';
import { getPluginBySlug, runCustomPluginReport } from './plugins';
import {
  WorkerEnv,
  CORS_HEADERS,
  DEFAULT_SELLER_WALLET,
  shortAddress,
} from './solana402';

const SOLANA_MAINNET_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const DEFAULT_BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

const ACTIONS_HEADERS: Record<string, string> = {
  ...CORS_HEADERS,
  'Content-Type': 'application/json; charset=utf-8',
  'X-Action-Version': '2.2.1',
  'X-Blockchain-Ids': SOLANA_MAINNET_CAIP2,
};

function actionsJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: ACTIONS_HEADERS,
  });
}

function makeBlinkIcon(priceDisplay: string, subtitle: string): string {
  const safeSub = subtitle.replace(/[<>&"']/g, '').slice(0, 36);
  return (
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
        <rect width="400" height="400" fill="#FAF8F5"/>
        <rect x="24" y="24" width="352" height="352" rx="20" fill="#FFFFFF" stroke="#1A1A1A" stroke-width="8"/>
        <circle cx="200" cy="150" r="72" fill="#FFD166" stroke="#1A1A1A" stroke-width="7"/>
        <text x="200" y="172" text-anchor="middle" font-family="monospace" font-size="64" font-weight="700" fill="#1A1A1A">$</text>
        <text x="200" y="278" text-anchor="middle" font-family="sans-serif" font-size="42" font-weight="800" fill="#1A1A1A">payKA x402</text>
        <text x="200" y="324" text-anchor="middle" font-family="monospace" font-size="18" font-weight="700" fill="#0D9488">${priceDisplay} · ${safeSub}</text>
      </svg>`
    )
  );
}

/**
 * GET /actions.json — Solana Blinks discovery rules
 */
export function handleActionsJson(): Response {
  return actionsJson({
    rules: [
      {
        pathPattern: '/api/actions/**',
        apiPath: '/api/actions/**',
      },
    ],
  });
}

/**
 * GET /api/actions/:slug — Dynamic Blink Action Metadata (built-in or KV custom plugin)
 */
export async function handleGetAction(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const baseOrigin = env.PUBLIC_BASE_URL || url.origin;
  const plugin = await getPluginBySlug(slug, env);

  if (!plugin && slug !== 'rug-check') {
    return actionsJson({ error: `Solana Action "${slug}" not found.` }, 404);
  }

  const title = plugin ? plugin.title : 'Solana Token Rug Check';
  const priceUsdc = plugin ? plugin.priceUsdc : 0.25;
  const sellerWallet = plugin?.payoutWallet || env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET;
  const actionSlug = plugin ? plugin.slug : 'rug-check';
  const description = plugin
    ? `${plugin.description} Non-custodial x402 split: 95% direct to ${shortAddress(sellerWallet)}, 5% payKA.`
    : `Instant CoinGecko Analyst API safety score, DEX liquidity, Top 10 holders & mint/freeze verification. Non-custodial x402 split: 95% direct to ${shortAddress(sellerWallet)}, 5% payKA.`;

  return actionsJson({
    type: 'action',
    icon: makeBlinkIcon(`$${priceUsdc.toFixed(2)} USDC`, title),
    title: `payKA — ${title} ($${priceUsdc.toFixed(2)} USDC)`,
    description,
    label: `Pay $${priceUsdc.toFixed(2)} USDC & Run`,
    links: {
      actions: [
        {
          type: 'transaction',
          label: `Audit BONK ($${priceUsdc.toFixed(2)} USDC)`,
          href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint=${DEFAULT_BONK_MINT}`,
        },
        {
          type: 'transaction',
          label: `Audit Custom Mint ($${priceUsdc.toFixed(2)})`,
          href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint={mint}`,
          parameters: [
            {
              name: 'mint',
              label: 'Paste Solana SPL Token Mint Address',
              required: true,
            },
          ],
        },
      ],
    },
  });
}

/**
 * POST /api/actions/:slug — Builds grounded Blink response with live CoinGecko Pro preview
 */
export async function handlePostAction(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const mint = (url.searchParams.get('mint') || DEFAULT_BONK_MINT).trim();
  const plugin = await getPluginBySlug(slug, env);

  if (!plugin && slug !== 'rug-check') {
    return actionsJson({ error: `Solana Action "${slug}" not found.` }, 404);
  }

  const priceUsdc = plugin ? plugin.priceUsdc : 0.25;
  const sellerWallet = plugin?.payoutWallet || env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET;

  let body: { account?: string } = {};
  try {
    body = (await request.json()) as { account?: string };
  } catch {
    return actionsJson({ error: 'Expected JSON body with { "account": "<SOLANA_PUBKEY>" }.' }, 400);
  }

  const account = (body.account || '').trim();
  if (!account || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account)) {
    return actionsJson(
      { error: 'Invalid or missing Solana "account" public key in POST body.' },
      400
    );
  }

  try {
    const report =
      plugin && plugin.isCustomSellerTool
        ? await runCustomPluginReport(plugin, mint, env)
        : await getRugCheckReport(mint, env);

    const memoPayload = JSON.stringify({
      protocol: 'payka-x402-blink',
      plugin_slug: plugin?.slug || 'rug-check',
      payer: account,
      recipient_95pct: sellerWallet,
      amount_usdc: priceUsdc,
      mint: report.token.mint,
      symbol: report.token.symbol,
      safety_score: report.safety_score,
      fetched_at: report.fetched_at,
    });

    const bytes = new TextEncoder().encode(memoPayload);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const serializedIntent = btoa(binary);

    return actionsJson({
      type: 'transaction',
      transaction: serializedIntent,
      message: `${report.token.symbol} (${report.safety_score}/100 ${report.risk_label}) · Liquidity: ${report.token.liquidity_display} · Top 10: ${report.token.top_10_display} · Grounded via ${report.provider}`,
      payka_preview: {
        plugin: plugin?.title || 'Token Due-Diligence & Rug Check',
        safety_score: report.safety_score,
        risk_label: report.risk_label,
        token: report.token,
        non_custodial_split: {
          seller_wallet: sellerWallet,
          seller_usdc: Number((priceUsdc * 0.95).toFixed(4)),
          payka_fee_usdc: Number((priceUsdc * 0.05).toFixed(4)),
        },
        citations: report.citations,
      },
    });
  } catch (err) {
    return actionsJson(
      {
        error: err instanceof Error ? err.message : 'Failed to build Solana Blink report.',
      },
      400
    );
  }
}
