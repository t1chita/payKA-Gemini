/**
 * payKA — Unified Cloudflare Worker (Frontend Static Assets + Live CoinGecko Pro API + KV Plugins + x402 + MCP + Blinks)
 *
 * Routes:
 *  - GET   /health                      -> Worker health, KV binding & CoinGecko Pro tier status
 *  - GET   /api/v1/plugins              -> Built-in + KV-persisted Seller Studio plugins
 *  - POST  /api/v1/plugins              -> Persist new custom plugin into PAYKA_TOOLS KV
 *  - PATCH /api/v1/plugins/:slug        -> Pause/resume KV plugin
 *  - GET   /api/v1/run/:slug            -> Run any KV custom or built-in plugin behind HTTP 402
 *  - GET   /api/v1/rug-check            -> Tool 1 ($0.25 USDC, HTTP 402 gated, live CoinGecko Pro)
 *  - GET   /api/v1/why-moved            -> Tool 2 ($0.10 USDC, HTTP 402 gated, live CoinGecko Pro)
 *  - GET   /api/v1/swap-guard           -> Tool 3 ($0.05 USDC, HTTP 402 gated, live CoinGecko Pro)
 *  - GET   /api/v1/new-pool-scout       -> Tool 4 ($0.15 USDC, HTTP 402 gated, live /new_pools)
 *  - GET   /api/v1/dao-treasury         -> Tool 5 ($0.50 USDC, HTTP 402 gated, live /coins + OHLCV)
 *  - GET   /api/v1/whale-flow           -> Tool 6 ($0.20 USDC, HTTP 402 gated, live whale /trades)
 *  - GET/POST /mcp                      -> Live MCP JSON-RPC 2.0 server (dynamically registers KV plugins)
 *  - GET   /actions.json                -> Solana Actions / Blinks discovery rules
 *  - GET/POST /api/actions/:slug        -> Dynamic Solana Blinks (built-in & KV plugins)
 *  - GET   /blink/:slug                 -> X (Twitter) Large Image Card & Blink share landing page
 *  - POST  /api/v1/telegram/webhook     -> Live Telegram Bot webhook (zero-emoji, 14 sketchbook visuals)
 *  - GET   /api/v1/telegram/status      -> Safe Telegram Bot status endpoint
 *  - POST  /api/v1/telegram/setup       -> Registers Telegram webhook & bot command menu
 *  - GET   /*                           -> Serves payKA frontend via Workers Static Assets (`env.ASSETS`)
 */

import {
  getRugCheckReport,
  getWhyMovedReport,
  getSwapGuardReport,
  getNewPoolScoutReport,
  getDaoTreasuryAuditReport,
  getWhaleFlowReport,
  getCoinGeckoTierLabel,
  isValidSolanaMint,
} from './coingecko';
import {
  handleListPlugins,
  handleCreatePlugin,
  handlePatchPlugin,
  listCustomPlugins,
  getPluginBySlug,
  runCustomPluginReport,
} from './plugins';
import {
  WorkerEnv,
  CORS_HEADERS,
  DEFAULT_SELLER_WALLET,
  MAX_TX_AGE_SECONDS,
  jsonResponse,
  shortAddress,
  extractPaymentSignature,
  extractPaymentChallengeId,
  verifyPaymentSignature,
  buildPaymentReceiptHeaders,
  getSolanaRpcUrl,
  fetchSolanaRpcWithFallback,
  getExpectedUsdcMint,
  isDevnetRpc,
  isDemoSignatureAllowed,
  loadStoredChallenge,
  findTransactionSignatureByReference,
} from './solana402';
import { isValidSolanaPublicKey } from './solanaTx';
import { handleMcpRequest } from './mcp';
import {
  handleActionsJson,
  handleGetAction,
  handlePostAction,
  handleBlinkSharePage,
} from './actions';
import {
  handleTelegramWebhook,
  handleTelegramStatus,
  handleTelegramSetup,
  handleTelegramDeliver,
} from './telegram';

const DEFAULT_BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    // P0-1: NEVER accept a payee from request query params — always resolve server-side!
    const treasuryWallet = (env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();

    try {
      // 1. Health & Discovery
      if (path === '/health') {
        const customPlugins = await listCustomPlugins(env);
        const rpcUrl = getSolanaRpcUrl(env);
        const isCustomRpc =
          Boolean(env.SOLANA_RPC_URL) &&
          !rpcUrl.includes('api.mainnet-beta.solana.com') &&
          !rpcUrl.includes('solana-rpc.publicnode.com') &&
          !rpcUrl.includes('api.devnet.solana.com');
        return jsonResponse({
          ok: true,
          service: 'payKA Unified x402 Worker',
          version: '1.4.0',
          origin: url.origin,
          kv_bound: Boolean(env.PAYKA_TOOLS),
          custom_plugins_count: customPlugins.length,
          coingecko_tier: getCoinGeckoTierLabel(env),
          solana_network: isDevnetRpc(env) ? 'solana-devnet' : 'solana-mainnet',
          usdc_mint: getExpectedUsdcMint(env),
          treasury_wallet: treasuryWallet,
          treasury_wallet_short: shortAddress(treasuryWallet),
          custom_solana_rpc_secret: isCustomRpc,
          allow_demo_signature: isDemoSignatureAllowed(env),
          telegram_bot_configured: Boolean((env.TELEGRAM_BOT_TOKEN || '').trim()),
          strict_split_verification: true,
          challenge_reference_binding: true,
          two_phase_redemption: true,
          max_tx_age_seconds: MAX_TX_AGE_SECONDS,
          replay_protection: Boolean(env.PAYKA_TOOLS)
            ? 'Cloudflare KV (used_sig:<tx>, 7d TTL)'
            : 'In-memory isolate fallback',
          non_custodial_split: '95% Seller / 5% payKA',
          endpoints: [
            'GET  /api/v1/plugins',
            'POST /api/v1/plugins',
            'PATCH /api/v1/plugins/:slug (Ed25519 owner signature required)',
            'GET  /api/v1/challenge-status?challengeId=<id> (Solana Pay reference lookup)',
            'POST /api/v1/solana-rpc (whitelisted wallet tx helper)',
            'GET  /api/v1/run/:slug?mint=<SOLANA_MINT>',
            'GET  /api/v1/rug-check?mint=<SOLANA_MINT> ($0.25 USDC)',
            'GET  /api/v1/why-moved?mint=<SOLANA_MINT> ($0.10 USDC)',
            'GET  /api/v1/swap-guard?mint=<SOLANA_MINT>&quotePrice=<USD> ($0.05 USDC)',
            'GET  /api/v1/new-pool-scout?mint=<SOLANA_MINT> ($0.15 USDC)',
            'GET  /api/v1/dao-treasury?mint=<SOLANA_MINT> ($0.50 USDC)',
            'GET  /api/v1/whale-flow?mint=<SOLANA_MINT> ($0.20 USDC)',
            'POST /api/v1/telegram/webhook (Telegram Bot webhook)',
            'GET  /api/v1/telegram/status (Telegram Bot status)',
            'POST /api/v1/telegram/setup (Register Telegram webhook + commands)',
            'POST /api/v1/telegram/deliver (HMAC-verified Mini App -> Telegram delivery)',
            'POST /mcp (JSON-RPC 2.0 MCP Server — 6 built-ins + dynamic KV plugins)',
            'GET  /actions.json & GET/POST /api/actions/:slug (Solana Blinks wire tx)',
            'GET  /blink/:slug (X / OpenGraph Share Card & Blink Landing Page)',
          ],
          timestamp: new Date().toISOString(),
        });
      }

      // 1a. Solana Pay Challenge Reference Lookup (Powers Mobile & Telegram Auto-Detection — P0-7)
      if (path === '/api/v1/challenge-status' && request.method === 'GET') {
        const challengeId = (url.searchParams.get('challengeId') || '').trim();
        if (!challengeId) {
          return jsonResponse({ ok: false, error: 'missing_challenge_id' }, 400);
        }
        const stored = await loadStoredChallenge(challengeId, env);
        if (!stored) {
          return jsonResponse({ ok: false, found: false, expired: true }, 404);
        }
        if (Date.now() > Date.parse(stored.expires_at)) {
          return jsonResponse({ ok: false, found: false, expired: true }, 410);
        }
        const lookup = await findTransactionSignatureByReference(stored.reference, env);
        return jsonResponse({
          ok: true,
          challenge_id: stored.challenge_id,
          reference: stored.reference,
          expires_at: stored.expires_at,
          paid: lookup.found,
          signature: lookup.signature || null,
        });
      }

      // 1b. Whitelisted Solana RPC Proxy for Browser Wallets (keeps Helius/QuickNode secret server-side)
      if (path === '/api/v1/solana-rpc' && request.method === 'POST') {
        const ALLOWED_RPC_METHODS = new Set([
          'getLatestBlockhash',
          'getAccountInfo',
          'getTokenAccountsByOwner',
          'sendTransaction',
          'getSignatureStatuses',
        ]);
        let body: { jsonrpc?: string; id?: unknown; method?: string; params?: unknown[] };
        try {
          body = (await request.json()) as any;
        } catch {
          return jsonResponse({ error: 'invalid_json', message: 'Expected valid JSON-RPC body.' }, 400);
        }
        if (!body?.method || !ALLOWED_RPC_METHODS.has(body.method)) {
          return jsonResponse(
            {
              error: 'rpc_method_not_allowed',
              message: `Method "${body?.method || ''}" is not permitted on /api/v1/solana-rpc.`,
              allowed_methods: Array.from(ALLOWED_RPC_METHODS),
            },
            403
          );
        }
        const upstream = await fetchSolanaRpcWithFallback(env, {
          jsonrpc: '2.0',
          id: body.id ?? 1,
          method: body.method,
          params: Array.isArray(body.params) ? body.params : [],
        });
        const text = await upstream.text();
        return new Response(text, {
          status: upstream.status,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            ...CORS_HEADERS,
          },
        });
      }

      // 2. Persistent KV Plugins CRUD
      if (path === '/api/v1/plugins') {
        if (request.method === 'GET') return await handleListPlugins(env);
        if (request.method === 'POST') return await handleCreatePlugin(request, env);
      }
      if (path.startsWith('/api/v1/plugins/') && request.method === 'PATCH') {
        const slug = decodeURIComponent(path.slice('/api/v1/plugins/'.length));
        return await handlePatchPlugin(slug, request, env);
      }

      // 3. Dynamic Solana Actions / Blinks & X Share Cards
      if (path === '/actions.json' && request.method === 'GET') {
        return handleActionsJson();
      }
      if (path.startsWith('/api/actions/')) {
        const slug = decodeURIComponent(path.slice('/api/actions/'.length));
        if (request.method === 'GET') return await handleGetAction(slug, request, env);
        if (request.method === 'POST') return await handlePostAction(slug, request, env);
      }
      if ((path.startsWith('/blink/') || path.startsWith('/x/')) && request.method === 'GET') {
        const prefix = path.startsWith('/blink/') ? '/blink/' : '/x/';
        const slug = decodeURIComponent(path.slice(prefix.length));
        return await handleBlinkSharePage(slug, request, env);
      }

      // 4. Live MCP JSON-RPC 2.0 Server (with dynamic KV plugins)
      if (path === '/mcp') {
        return await handleMcpRequest(request, env);
      }

      // 4b. Telegram Bot Webhook, Status & Registration
      if (path === '/api/v1/telegram/status' && request.method === 'GET') {
        return handleTelegramStatus(request, env);
      }
      if (path === '/api/v1/telegram/webhook' && request.method === 'POST') {
        return await handleTelegramWebhook(request, env);
      }
      if (path === '/api/v1/telegram/setup' && request.method === 'POST') {
        return await handleTelegramSetup(request, env);
      }
      if (path === '/api/v1/telegram/deliver' && request.method === 'POST') {
        return await handleTelegramDeliver(request, env);
      }

      // 5. Dedicated Built-In Live CoinGecko Pro Endpoints (Tools 1–6 — ALWAYS pay server treasuryWallet, P0-1)
      if (path === '/api/v1/rug-check' && request.method === 'GET') {
        return await handlePaidTool({
          request,
          env,
          priceUsdc: 0.25,
          sellerWallet: treasuryWallet,
          run: (mint) => getRugCheckReport(mint, env),
        });
      }

      if (path === '/api/v1/why-moved' && request.method === 'GET') {
        return await handlePaidTool({
          request,
          env,
          priceUsdc: 0.1,
          sellerWallet: treasuryWallet,
          run: (mint) => getWhyMovedReport(mint, env),
        });
      }

      if (path === '/api/v1/swap-guard' && request.method === 'GET') {
        const quoteParam = url.searchParams.get('quotePrice');
        const quoteNum = quoteParam !== null && quoteParam !== '' ? Number(quoteParam) : null;
        return await handlePaidTool({
          request,
          env,
          priceUsdc: 0.05,
          sellerWallet: treasuryWallet,
          run: (mint) => getSwapGuardReport(mint, quoteNum, env),
        });
      }

      if (path === '/api/v1/new-pool-scout' && request.method === 'GET') {
        return await handlePaidTool({
          request,
          env,
          priceUsdc: 0.15,
          sellerWallet: treasuryWallet,
          run: (mint) => getNewPoolScoutReport(mint, env),
        });
      }

      if (path === '/api/v1/dao-treasury' && request.method === 'GET') {
        return await handlePaidTool({
          request,
          env,
          priceUsdc: 0.5,
          sellerWallet: treasuryWallet,
          run: (mint) => getDaoTreasuryAuditReport(mint, env),
        });
      }

      if (path === '/api/v1/whale-flow' && request.method === 'GET') {
        return await handlePaidTool({
          request,
          env,
          priceUsdc: 0.2,
          sellerWallet: treasuryWallet,
          run: (mint) => getWhaleFlowReport(mint, env),
        });
      }

      // 6. Dynamic Plugin Runner (`GET /api/v1/run/:slug` & legacy `/api/v1/tools/:slug`)
      if (
        (path.startsWith('/api/v1/run/') || path.startsWith('/api/v1/tools/')) &&
        request.method === 'GET'
      ) {
        const prefix = path.startsWith('/api/v1/run/') ? '/api/v1/run/' : '/api/v1/tools/';
        const slug = decodeURIComponent(path.slice(prefix.length));
        const plugin = await getPluginBySlug(slug, env);

        if (!plugin) {
          return jsonResponse(
            { error: 'plugin_not_found', message: `Plugin "${slug}" was not found in PAYKA_TOOLS KV.` },
            404
          );
        }

        if (plugin.paused) {
          return jsonResponse(
            { error: 'plugin_paused', message: `Plugin "${plugin.title}" is currently paused by its builder.` },
            503
          );
        }

        const resolvedPayee = plugin.isCustomSellerTool ? plugin.payoutWallet : treasuryWallet;
        if (!isValidSolanaPublicKey(resolvedPayee)) {
          return jsonResponse(
            {
              error: 'invalid_plugin_payout_wallet',
              message: `Plugin "${plugin.slug}" has an invalid payout wallet and cannot accept payments.`,
            },
            500
          );
        }

        return await handlePaidTool({
          request,
          env,
          priceUsdc: plugin.priceUsdc,
          sellerWallet: resolvedPayee,
          run: (mint) => {
            if (!plugin.isCustomSellerTool) {
              if (plugin.id === 'spike-explainer') return getWhyMovedReport(mint, env);
              if (plugin.id === 'swap-price-guard') return getSwapGuardReport(mint, null, env);
              if (plugin.id === 'new-pool-scout') return getNewPoolScoutReport(mint, env);
              if (plugin.id === 'dao-treasury-audit') return getDaoTreasuryAuditReport(mint, env);
              if (plugin.id === 'whale-flow-snapshot') return getWhaleFlowReport(mint, env);
              return getRugCheckReport(mint, env);
            }
            return runCustomPluginReport(plugin, mint, env);
          },
        });
      }

      // 7. Unknown /api/* routes return crisp JSON 404
      if (path.startsWith('/api/')) {
        return jsonResponse({ error: 'not_found', path }, 404);
      }

      // 8. Unified Frontend Static Assets Fallback (serves index.html, styles/*, src/*)
      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: 'not_found', path }, 404);
    } catch (err) {
      return jsonResponse(
        {
          error: 'internal_error',
          message: err instanceof Error ? err.message : String(err),
        },
        500
      );
    }
  },
};

async function handlePaidTool(params: {
  request: Request;
  env: WorkerEnv;
  priceUsdc: number;
  sellerWallet: string;
  run: (mint: string) => Promise<any>;
}): Promise<Response> {
  const url = new URL(params.request.url);
  const mint = (url.searchParams.get('mint') || DEFAULT_BONK_MINT).trim();

  // P0-5: Validate 32-byte Solana mint BEFORE checking or verifying payment!
  if (!isValidSolanaMint(mint) || !isValidSolanaPublicKey(mint)) {
    return jsonResponse(
      {
        error: 'invalid_mint',
        message: `Invalid Solana token mint "${mint}". Expected a valid 32-byte Base58 public key.`,
      },
      400
    );
  }

  const sig = extractPaymentSignature(params.request);
  const challengeId = extractPaymentChallengeId(params.request);
  const verification = await verifyPaymentSignature({
    signature: sig,
    challengeId,
    amountUsdc: params.priceUsdc,
    recipient: params.sellerWallet,
    resource: `${url.pathname}?mint=${mint}`,
    env: params.env,
  });

  if (!verification.ok) {
    return verification.response;
  }

  try {
    const report = await params.run(mint);
    // P0-5: Commit redemption ONLY AFTER CoinGecko succeeds so upstream errors never burn payments!
    await verification.commitRedemption();

    return jsonResponse(
      {
        status: '200 OK',
        payment_receipt: verification.receipt,
        report,
      },
      200,
      buildPaymentReceiptHeaders(verification.receipt, report.provider)
    );
  } catch (err) {
    return jsonResponse(
      {
        error: 'coingecko_upstream_error',
        payment_redeemed: false,
        message: `CoinGecko upstream failed (your payment was NOT burned — retry with the same signature and challenge ID): ${err instanceof Error ? err.message : String(err)}`,
      },
      502
    );
  }
}
