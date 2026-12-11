/**
 * payKA — Dynamic Solana Actions / Blinks & X (Twitter) Share Card Engine
 *
 * Implements:
 *  - GET  /actions.json          -> Solana Blinks discovery rules (/api/actions/** and /blink/**)
 *  - GET  /api/actions/:slug     -> Dynamic Solana Action metadata (all 6 built-ins + KV plugins, HTTPS PNG icon)
 *  - POST /api/actions/:slug     -> Live grounded CoinGecko Pro report + x402 Blink transaction payload
 *  - GET  /blink/:slug           -> X (Twitter) Large Image Card + OpenGraph landing page with 1-click launch
 */

import {
  GroundedReportResponse,
  getRugCheckReport,
  getWhyMovedReport,
  getSwapGuardReport,
  getNewPoolScoutReport,
  getDaoTreasuryAuditReport,
  getWhaleFlowReport,
  isValidSolanaMint,
} from './coingecko';
import {
  PaykaPluginRecord,
  getPluginBySlug,
  runCustomPluginReport,
} from './plugins';
import {
  WorkerEnv,
  CORS_HEADERS,
  DEFAULT_SELLER_WALLET,
  shortAddress,
} from './solana402';

const SOLANA_MAINNET_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const DEFAULT_BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const DEFAULT_JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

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

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function selectBlinkVisualFile(plugin: PaykaPluginRecord | null): string {
  if (!plugin) return '03_http402_gate.png';
  if (plugin.id === 'whale-flow-snapshot') return '07_tool_whale_flow.png';
  if (plugin.id === 'new-pool-scout') return '08_tool_new_pools.png';
  if (plugin.id === 'swap-price-guard') return '09_tool_swap_safe.png';
  if (plugin.id === 'spike-explainer') return '11_tool_why_moved.png';
  if (plugin.id === 'dao-treasury-audit') return '12_tool_dao_treasury.png';
  if (plugin.id === 'rug-check') return '04_verdict_low_risk.png';
  return '14_seller_studio_blink.png';
}

async function resolveActionPlugin(
  slug: string,
  env: WorkerEnv
): Promise<PaykaPluginRecord | null> {
  const normalized = slug === 'rug-check' ? 'sol-rug-check' : slug;
  return getPluginBySlug(normalized, env);
}

async function runBlinkReport(
  plugin: PaykaPluginRecord | null,
  mint: string,
  quotePrice: number | null,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
  if (!plugin || plugin.id === 'rug-check') {
    return getRugCheckReport(mint, env);
  }
  if (!plugin.isCustomSellerTool) {
    if (plugin.id === 'spike-explainer') return getWhyMovedReport(mint, env);
    if (plugin.id === 'swap-price-guard') return getSwapGuardReport(mint, quotePrice, env);
    if (plugin.id === 'new-pool-scout') return getNewPoolScoutReport(mint, env);
    if (plugin.id === 'dao-treasury-audit') return getDaoTreasuryAuditReport(mint, env);
    if (plugin.id === 'whale-flow-snapshot') return getWhaleFlowReport(mint, env);
    return getRugCheckReport(mint, env);
  }
  return runCustomPluginReport(plugin, mint, env);
}

/**
 * GET /actions.json — Solana Blinks discovery rules (supports both /api/actions/** and /blink/**)
 */
export function handleActionsJson(): Response {
  return actionsJson({
    rules: [
      {
        pathPattern: '/api/actions/**',
        apiPath: '/api/actions/**',
      },
      {
        pathPattern: '/blink/*',
        apiPath: '/api/actions/*',
      },
    ],
  });
}

/**
 * GET /api/actions/:slug — Dynamic Blink Action Metadata (all 6 built-ins + KV custom plugins)
 */
export async function handleGetAction(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const baseOrigin = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
  const plugin = await resolveActionPlugin(slug, env);

  if (!plugin) {
    return actionsJson({ error: `Solana Action "${slug}" not found.` }, 404);
  }

  if (plugin.paused) {
    return actionsJson({ error: `Solana Action "${plugin.title}" is paused by its creator.` }, 503);
  }

  const title = plugin.title;
  const priceUsdc = plugin.priceUsdc;
  const sellerWallet = plugin.payoutWallet || env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET;
  const actionSlug = plugin.slug;
  const iconUrl = `${baseOrigin}/assets/tg/${selectBlinkVisualFile(plugin)}`;
  const description = `${plugin.description} Non-custodial x402 split: 95% direct to ${shortAddress(sellerWallet)}, 5% payKA.`;

  return actionsJson({
    type: 'action',
    icon: iconUrl,
    title: `payKA — ${title} ($${priceUsdc.toFixed(2)} USDC)`,
    description,
    label: `Pay $${priceUsdc.toFixed(2)} USDC & Run`,
    links: {
      actions: [
        {
          type: 'transaction',
          label: `Audit BONK ($${priceUsdc.toFixed(2)})`,
          href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint=${DEFAULT_BONK_MINT}`,
        },
        {
          type: 'transaction',
          label: `Audit JUP ($${priceUsdc.toFixed(2)})`,
          href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint=${DEFAULT_JUP_MINT}`,
        },
        {
          type: 'transaction',
          label: `Run Custom Mint ($${priceUsdc.toFixed(2)})`,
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
 * POST /api/actions/:slug — Builds grounded Blink response across all 6 tools & KV plugins
 */
export async function handlePostAction(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const mint = (url.searchParams.get('mint') || DEFAULT_BONK_MINT).trim();
  const quoteParam = url.searchParams.get('quotePrice');
  const quoteNum = quoteParam !== null && quoteParam !== '' ? Number(quoteParam) : null;
  const plugin = await resolveActionPlugin(slug, env);

  if (!plugin) {
    return actionsJson({ error: `Solana Action "${slug}" not found.` }, 404);
  }

  if (plugin.paused) {
    return actionsJson({ error: `Solana Action "${plugin.title}" is paused by its creator.` }, 503);
  }

  if (!isValidSolanaMint(mint)) {
    return actionsJson(
      { error: `Invalid Solana token mint "${mint}". Expected 32-44 Base58 characters.` },
      400
    );
  }

  const priceUsdc = plugin.priceUsdc;
  const sellerWallet = plugin.payoutWallet || env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET;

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
    const report = await runBlinkReport(plugin, mint, quoteNum, env);

    const memoPayload = JSON.stringify({
      protocol: 'payka-x402-blink',
      plugin_slug: plugin.slug,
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
        plugin: plugin.title,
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

/**
 * GET /blink/:slug — X (Twitter) Large Image Card & OpenGraph Share Landing Page
 *
 * When pasted on X:
 *  - Blink-enabled wallets (Phantom, Backpack, Solflare) unfurl /api/actions/:slug interactively via /actions.json.
 *  - Standard X web/mobile feeds crawl the OpenGraph + Twitter Summary Large Image tags and display payKA's
 *    sketchbook visual card, linking cleanly to this landing page with 1-click checkout.
 */
export async function handleBlinkSharePage(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const baseOrigin = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
  const mintParam = (url.searchParams.get('mint') || '').trim();
  const validMint = isValidSolanaMint(mintParam) ? mintParam : '';
  const plugin = await resolveActionPlugin(slug, env);

  if (!plugin) {
    return new Response(
      `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><title>payKA — Tool Not Found</title></head><body style="font-family:sans-serif;background:#FAF8F5;color:#1A1A1A;padding:48px;text-align:center;"><h1>payKA Endpoint Not Found</h1><p>No tool matches slug "${escapeHtml(slug)}".</p><p><a href="${escapeHtml(baseOrigin)}">Open payKA Marketplace</a></p></body></html>`,
      {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS_HEADERS },
      }
    );
  }

  const cardImage = `${baseOrigin}/assets/tg/${selectBlinkVisualFile(plugin)}`;
  const canonicalUrl = `${baseOrigin}/blink/${encodeURIComponent(plugin.slug)}${
    validMint ? `?mint=${encodeURIComponent(validMint)}` : ''
  }`;
  const appLaunchUrl = `${baseOrigin}/?tool=${encodeURIComponent(plugin.slug)}${
    validMint ? `&mint=${encodeURIComponent(validMint)}` : ''
  }`;
  const actionUrl = `solana-action:${baseOrigin}/api/actions/${encodeURIComponent(plugin.slug)}${
    validMint ? `?mint=${encodeURIComponent(validMint)}` : ''
  }`;
  const dialToUrl = `https://dial.to/?action=${encodeURIComponent(actionUrl)}`;

  const sellerUsdc = (plugin.priceUsdc * 0.95).toFixed(4);
  const platformUsdc = (plugin.priceUsdc * 0.05).toFixed(4);
  const sellerWallet = plugin.payoutWallet || env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET;

  const ogTitle = `payKA — ${plugin.title} ($${plugin.priceUsdc.toFixed(2)} USDC)`;
  const ogDescription = `${plugin.description} Pay per answer via Solana x402 (95% direct to creator, live CoinGecko Analyst API).`;

  const tweetText = `${plugin.title} on payKA — $${plugin.priceUsdc.toFixed(2)} USDC per verified CoinGecko onchain check (zero subscriptions, 95% direct to creator via Solana x402):`;
  const shareOnXUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(canonicalUrl)}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(ogTitle)}</title>
  <meta name="description" content="${escapeHtml(ogDescription)}" />

  <!-- OpenGraph / X (Twitter) Summary Large Image Card -->
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="payKA" />
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(ogDescription)}" />
  <meta property="og:image" content="${escapeHtml(cardImage)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="675" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(ogTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(ogDescription)}" />
  <meta name="twitter:image" content="${escapeHtml(cardImage)}" />

  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&family=Patrick+Hand&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background-color: #FAF8F5;
      background-image: radial-gradient(rgba(26, 26, 26, 0.06) 1px, transparent 1px);
      background-size: 22px 22px;
      color: #1A1A1A;
      font-family: 'Inter', -apple-system, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 28px 16px;
    }
    .wrap {
      width: 100%;
      max-width: 780px;
      background: #FFFFFF;
      border: 2.5px solid #1A1A1A;
      border-radius: 10px;
      box-shadow: 5px 5px 0px #1A1A1A;
      overflow: hidden;
    }
    .hero-img {
      display: block;
      width: 100%;
      height: auto;
      border-bottom: 2px solid #1A1A1A;
    }
    .content {
      padding: 26px 28px 28px;
    }
    .meta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
    }
    .pill {
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      font-weight: 700;
      padding: 4px 10px;
      border: 1.5px solid #1A1A1A;
      border-radius: 999px;
      background: #FFF3B0;
    }
    .pill-mint {
      background: #D8F8E8;
      color: #0D9488;
    }
    h1 {
      font-family: 'Patrick Hand', cursive;
      font-size: 38px;
      line-height: 1.1;
      margin: 0 0 10px;
    }
    p {
      margin: 0 0 16px;
      color: #3F3F46;
      line-height: 1.55;
      font-size: 15px;
    }
    .split-box {
      background: #FAF8F5;
      border: 1.5px solid #1A1A1A;
      border-radius: 8px;
      padding: 12px 14px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 12.5px;
      margin-bottom: 18px;
      display: grid;
      gap: 5px;
    }
    .endpoints {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 20px;
    }
    .ep {
      font-family: 'JetBrains Mono', monospace;
      font-size: 11px;
      padding: 3px 8px;
      background: #F3EFE8;
      border: 1px solid #1A1A1A;
      border-radius: 5px;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      text-decoration: none;
      font-weight: 700;
      font-size: 14px;
      padding: 11px 18px;
      border: 2px solid #1A1A1A;
      border-radius: 8px;
      box-shadow: 3px 3px 0px #1A1A1A;
      color: #1A1A1A;
      background: #FFFFFF;
      transition: transform 90ms ease, box-shadow 90ms ease;
    }
    .btn:active {
      transform: translate(2px, 2px);
      box-shadow: none;
    }
    .btn-mint { background: #D8F8E8; }
    .btn-gold { background: #FFF3B0; }
    .btn-ink { background: #1A1A1A; color: #FFFFFF; }
    .foot {
      margin-top: 18px;
      padding-top: 12px;
      border-top: 1.5px dashed rgba(26, 26, 26, 0.2);
      font-size: 12px;
      color: #52525B;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
    }
    code {
      font-family: 'JetBrains Mono', monospace;
    }
  </style>
</head>
<body>
  <main class="wrap">
    <img class="hero-img" src="${escapeHtml(cardImage)}" alt="${escapeHtml(ogTitle)}" width="1200" height="675" />
    <section class="content">
      <div class="meta-row">
        <span class="pill pill-mint">${escapeHtml(plugin.category)}</span>
        <span class="pill">$${plugin.priceUsdc.toFixed(2)} USDC / CALL · HTTP 402</span>
      </div>
      <h1>${escapeHtml(plugin.title)}</h1>
      <p>${escapeHtml(plugin.description)}</p>

      <div class="split-box">
        <div><strong>Non-Custodial Solana Split:</strong> 95% Creator ($${sellerUsdc}) / 5% payKA ($${platformUsdc})</div>
        <div><strong>Creator Payout Wallet:</strong> ${escapeHtml(shortAddress(sellerWallet))}</div>
        ${validMint ? `<div><strong>Pre-Loaded Token Mint:</strong> ${escapeHtml(validMint)}</div>` : ''}
        <div><strong>Solana Blink Action:</strong> ${escapeHtml(actionUrl)}</div>
      </div>

      <div class="endpoints">
        ${plugin.endpoints.map((ep) => `<span class="ep">GET ${escapeHtml(ep)}</span>`).join('')}
      </div>

      <div class="actions">
        <a class="btn btn-mint" href="${escapeHtml(appLaunchUrl)}">Unlock in payKA ($${plugin.priceUsdc.toFixed(2)} USDC)</a>
        <a class="btn btn-gold" href="${escapeHtml(dialToUrl)}" target="_blank" rel="noopener noreferrer">Run via dial.to Blink</a>
        <a class="btn btn-ink" href="${escapeHtml(shareOnXUrl)}" target="_blank" rel="noopener noreferrer">Post on X</a>
      </div>

      <div class="foot">
        <span>payKA — Pay per answer, not per month</span>
        <span>Powered by CoinGecko Analyst API v3 &amp; Solana x402</span>
      </div>
    </section>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      ...CORS_HEADERS,
    },
  });
}
