/**
 * payKA — Production Solana Actions / Blinks, Solana Pay Wire Tx & X Share Card Engine
 *
 * Security & Spec Guarantees (Closes P0-4 & Powers P0-7 Mobile/Telegram Checkout):
 *  - GET  /actions.json          -> Blinks discovery rules (/api/actions/** and /blink/*)
 *  - GET  /api/actions/:slug     -> Solana Actions v2.2 metadata (real HTTPS PNG icons, neutral gate icon)
 *  - POST /api/actions/:slug     -> NEVER leaks unpaid CoinGecko reports; builds & returns a REAL
 *                                   signable Solana SPL USDC 95/5 TransferChecked wire transaction
 *                                   bound to a server-stored challenge reference key!
 *  - GET  /blink/:slug           -> X (Twitter) Large Image Card & OpenGraph landing page
 */

import {
  PaykaPluginRecord,
  getPluginBySlug,
} from './plugins';
import {
  WorkerEnv,
  CORS_HEADERS,
  DEFAULT_SELLER_WALLET,
  shortAddress,
  getExpectedUsdcMint,
  fetchSolanaRpcWithFallback,
  createAndStoreChallenge,
  loadStoredChallenge,
} from './solana402';
import {
  isValidSolanaPublicKey,
  deriveAssociatedTokenAddress,
  buildSplitUsdcWireTransaction,
} from './solanaTx';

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
  if (plugin.id === 'swap-price-guard') return '03_http402_gate.png';
  if (plugin.id === 'spike-explainer') return '11_tool_why_moved.png';
  if (plugin.id === 'dao-treasury-audit') return '12_tool_dao_treasury.png';
  if (plugin.id === 'rug-check') return '03_http402_gate.png';
  return '14_seller_studio_blink.png';
}

async function resolveActionPlugin(
  slug: string,
  env: WorkerEnv
): Promise<PaykaPluginRecord | null> {
  const normalized = slug === 'rug-check' ? 'sol-rug-check' : slug;
  return getPluginBySlug(normalized, env);
}

/**
 * GET /actions.json — Solana Blinks discovery rules (supports both /api/actions/** and /blink/*)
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
 * GET /api/actions/:slug — Dynamic Blink & Solana Pay Transaction-Request Metadata
 */
export async function handleGetAction(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const baseOrigin = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
  const challengeParam = (url.searchParams.get('challengeId') || '').trim();
  const mintParam = (url.searchParams.get('mint') || '').trim();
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

  const extraQuery = challengeParam ? `&challengeId=${encodeURIComponent(challengeParam)}` : '';

  const actionsList: Array<Record<string, unknown>> = [];
  if (mintParam && isValidSolanaPublicKey(mintParam)) {
    actionsList.push({
      type: 'transaction',
      label: `Pay $${priceUsdc.toFixed(2)} USDC & Unlock`,
      href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint=${encodeURIComponent(mintParam)}${extraQuery}`,
    });
  } else {
    actionsList.push(
      {
        type: 'transaction',
        label: `Audit BONK ($${priceUsdc.toFixed(2)})`,
        href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint=${DEFAULT_BONK_MINT}${extraQuery}`,
      },
      {
        type: 'transaction',
        label: `Audit JUP ($${priceUsdc.toFixed(2)})`,
        href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint=${DEFAULT_JUP_MINT}${extraQuery}`,
      },
      {
        type: 'transaction',
        label: `Run Custom Mint ($${priceUsdc.toFixed(2)})`,
        href: `${baseOrigin}/api/actions/${encodeURIComponent(actionSlug)}?mint={mint}${extraQuery}`,
        parameters: [
          {
            name: 'mint',
            label: 'Paste Solana SPL Token Mint Address',
            required: true,
          },
        ],
      }
    );
  }

  return actionsJson({
    type: 'action',
    icon: iconUrl,
    title: `payKA — ${title} ($${priceUsdc.toFixed(2)} USDC)`,
    description,
    label: `Pay $${priceUsdc.toFixed(2)} USDC`,
    links: {
      actions: actionsList,
    },
  });
}

/**
 * POST /api/actions/:slug — Compiles a REAL signable Solana SPL USDC 95/5 wire transaction
 * bound to a server-stored challenge reference key. NEVER returns unpaid CoinGecko data (P0-4).
 */
export async function handlePostAction(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const baseOrigin = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
  const mint = (url.searchParams.get('mint') || DEFAULT_BONK_MINT).trim();
  const challengeIdParam = (url.searchParams.get('challengeId') || '').trim();
  const plugin = await resolveActionPlugin(slug, env);

  if (!plugin) {
    return actionsJson({ error: `Solana Action "${slug}" not found.` }, 404);
  }

  if (plugin.paused) {
    return actionsJson({ error: `Solana Action "${plugin.title}" is paused by its creator.` }, 503);
  }

  if (!isValidSolanaPublicKey(mint)) {
    return actionsJson(
      { error: `Invalid Solana token mint "${mint}". Expected a valid 32-byte Base58 public key.` },
      400
    );
  }

  const treasuryWallet = (env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const sellerWallet = (plugin.isCustomSellerTool ? plugin.payoutWallet : treasuryWallet).trim();

  if (!isValidSolanaPublicKey(sellerWallet) || !isValidSolanaPublicKey(treasuryWallet)) {
    return actionsJson(
      { error: 'Plugin payout wallet is misconfigured and cannot receive Solana USDC.' },
      500
    );
  }

  let body: { account?: string } = {};
  try {
    body = (await request.json()) as { account?: string };
  } catch {
    return actionsJson({ error: 'Expected JSON body with { "account": "<SOLANA_PUBKEY>" }.' }, 400);
  }

  const account = (body.account || '').trim();
  if (!isValidSolanaPublicKey(account)) {
    return actionsJson(
      { error: 'Invalid or missing Solana "account" public key in POST body.' },
      400
    );
  }

  // Bind transaction to an existing valid challenge (from Mini App / Telegram) or issue a new one
  const resource = `/api/v1/run/${plugin.slug}?mint=${mint}`;
  let storedChallenge = challengeIdParam ? await loadStoredChallenge(challengeIdParam, env) : null;
  if (
    !storedChallenge ||
    Date.now() > Date.parse(storedChallenge.expires_at) ||
    storedChallenge.recipient !== sellerWallet
  ) {
    storedChallenge = await createAndStoreChallenge({
      amountUsdc: plugin.priceUsdc,
      recipient: sellerWallet,
      resource,
      env,
    });
  }

  const usdcMint = getExpectedUsdcMint(env);
  const sameRecipient = sellerWallet === treasuryWallet;

  try {
    const [sellerAta, platformAta] = await Promise.all([
      deriveAssociatedTokenAddress(sellerWallet, usdcMint),
      deriveAssociatedTokenAddress(treasuryWallet, usdcMint),
    ]);

    const [bhRes, sellerAtaRes, platformAtaRes] = await Promise.all([
      fetchSolanaRpcWithFallback(env, {
        jsonrpc: '2.0',
        id: 1,
        method: 'getLatestBlockhash',
        params: [{ commitment: 'confirmed' }],
      }),
      fetchSolanaRpcWithFallback(env, {
        jsonrpc: '2.0',
        id: 2,
        method: 'getAccountInfo',
        params: [sellerAta, { encoding: 'base64' }],
      }),
      sameRecipient
        ? Promise.resolve(null)
        : fetchSolanaRpcWithFallback(env, {
            jsonrpc: '2.0',
            id: 3,
            method: 'getAccountInfo',
            params: [platformAta, { encoding: 'base64' }],
          }),
    ]);

    if (!bhRes.ok) {
      return actionsJson(
        { error: `Failed to fetch Solana blockhash (HTTP ${bhRes.status}).` },
        502
      );
    }

    const bhJson = (await bhRes.json()) as { result?: { value?: { blockhash?: string } } };
    const recentBlockhash = bhJson.result?.value?.blockhash;
    if (!recentBlockhash) {
      return actionsJson({ error: 'Solana RPC returned no recent blockhash.' }, 502);
    }

    let createSellerAta = false;
    if (sellerAtaRes.ok) {
      const info = (await sellerAtaRes.json()) as { result?: { value?: unknown } };
      createSellerAta = !info.result?.value;
    }

    let createPlatformAta = false;
    if (!sameRecipient && platformAtaRes && platformAtaRes.ok) {
      const info = (await platformAtaRes.json()) as { result?: { value?: unknown } };
      createPlatformAta = !info.result?.value;
    }

    const compiled = await buildSplitUsdcWireTransaction({
      payer: account,
      usdcMint,
      sellerWallet,
      platformWallet: treasuryWallet,
      amountUsdc: plugin.priceUsdc,
      recentBlockhash,
      referenceKey: storedChallenge.reference,
      createSellerAta,
      createPlatformAta,
    });

    const unlockUrl = `${baseOrigin}/?tool=${encodeURIComponent(plugin.slug)}&mint=${encodeURIComponent(mint)}&challengeId=${encodeURIComponent(storedChallenge.challenge_id)}`;
    const iconUrl = `${baseOrigin}/assets/tg/${selectBlinkVisualFile(plugin)}`;

    return actionsJson({
      type: 'transaction',
      transaction: compiled.transactionBase64,
      message: `Sign $${plugin.priceUsdc.toFixed(2)} USDC (95% Seller / 5% payKA) to unlock ${plugin.title}. Challenge: ${storedChallenge.challenge_id}.`,
      links: {
        next: {
          type: 'inline',
          action: {
            type: 'completed',
            icon: iconUrl,
            title: `${plugin.title} — Payment Signed`,
            description: `Open ${unlockUrl} (or tap Check Payment Status in payKA Telegram Bot) to retrieve your verified live CoinGecko report.`,
            label: 'Payment Bound to Challenge',
          },
        },
      },
      payka_challenge: {
        challenge_id: storedChallenge.challenge_id,
        reference: storedChallenge.reference,
        expires_at: storedChallenge.expires_at,
        unlock_url: unlockUrl,
      },
    });
  } catch (err) {
    return actionsJson(
      {
        error: err instanceof Error ? err.message : 'Failed to build Solana SPL wire transaction.',
      },
      502
    );
  }
}

/**
 * GET /blink/:slug — X (Twitter) Large Image Card & OpenGraph Share Landing Page
 */
export async function handleBlinkSharePage(
  slug: string,
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const url = new URL(request.url);
  const baseOrigin = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
  const mintParam = (url.searchParams.get('mint') || '').trim();
  const validMint = isValidSolanaPublicKey(mintParam) ? mintParam : '';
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
  <link rel="icon" type="image/svg+xml" href="${escapeHtml(baseOrigin)}/assets/payka-mark.svg" />
  <meta name="description" content="${escapeHtml(ogDescription)}" />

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
    .content { padding: 26px 28px 28px; }
    .meta-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
    .pill { font-family: 'JetBrains Mono', monospace; font-size: 12px; font-weight: 700; padding: 4px 10px; border: 1.5px solid #1A1A1A; border-radius: 999px; background: #FFF3B0; }
    .pill-mint { background: #D8F8E8; color: #0D9488; }
    h1 { font-family: 'Patrick Hand', cursive; font-size: 38px; line-height: 1.1; margin: 0 0 10px; }
    p { margin: 0 0 16px; color: #3F3F46; line-height: 1.55; font-size: 15px; }
    .split-box { background: #FAF8F5; border: 1.5px solid #1A1A1A; border-radius: 8px; padding: 12px 14px; font-family: 'JetBrains Mono', monospace; font-size: 12.5px; margin-bottom: 18px; display: grid; gap: 5px; word-break: break-all; }
    .endpoints { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 20px; }
    .ep { font-family: 'JetBrains Mono', monospace; font-size: 11px; padding: 3px 8px; background: #F3EFE8; border: 1px solid #1A1A1A; border-radius: 5px; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; }
    .btn { display: inline-flex; align-items: center; justify-content: center; text-decoration: none; font-weight: 700; font-size: 14px; padding: 11px 18px; border: 2px solid #1A1A1A; border-radius: 8px; box-shadow: 3px 3px 0px #1A1A1A; color: #1A1A1A; background: #FFFFFF; }
    .btn-mint { background: #D8F8E8; }
    .btn-gold { background: #FFF3B0; }
    .btn-ink { background: #1A1A1A; color: #FFFFFF; }
    .foot { margin-top: 18px; padding-top: 12px; border-top: 1.5px dashed rgba(26, 26, 26, 0.2); font-size: 12px; color: #52525B; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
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
        <span style="display:inline-flex;align-items:center;gap:7px;"><img src="${escapeHtml(baseOrigin)}/assets/payka-mark.svg" width="20" height="20" alt="payKA" /><strong>payKA</strong> — Pay per answer, not per month</span>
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
