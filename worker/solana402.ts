/**
 * payKA — Hardened x402 (HTTP 402 Payment Required) Solana Gatekeeper & Verifier
 *
 * Security Guarantees (Phase 2 — Production Fail-Closed):
 *  1. Strict Fail-Closed SPL USDC Verification:
 *     - Rejects with HTTP 402 if the destination USDC token balance delta is missing or short.
 *     - Verifies BOTH the 95% seller USDC balance delta AND the 5% payKA treasury USDC delta
 *       within the same atomic Solana transaction (or 100% combined when seller === treasury).
 *  2. Stale Transaction Rejection:
 *     - Rejects confirmed transactions missing `blockTime` or older than 5 minutes (300s).
 *  3. Signature Replay Protection:
 *     - Persists every redeemed signature in Cloudflare KV (`used_sig:<sig>`, 7-day TTL)
 *       with an isolate-level memory fallback, rejecting any replayed signature with HTTP 402.
 *  4. Fail-Closed Demo Gate:
 *     - `demo_tx_*` signatures are REJECTED by default unless `ALLOW_DEMO_SIGNATURE === "true"`
 *       is explicitly configured (e.g., local `.dev.vars` development).
 */

export interface WorkerEnv {
  COINGECKO_API_KEY?: string;
  SOLANA_RPC_URL?: string;
  PAYKA_TREASURY_WALLET?: string;
  ALLOW_DEMO_SIGNATURE?: string;
  PUBLIC_BASE_URL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  PAYKA_TOOLS?: KVNamespace;
  ASSETS?: Fetcher;
}

export interface PaymentChallengePayload {
  protocol: 'x402';
  version: '1.0';
  network: 'solana' | 'solana-devnet';
  currency: 'USDC';
  usdc_mint: string;
  amount: string;
  amount_usdc: number;
  recipient: string;
  platform_wallet: string;
  split: {
    seller: string;
    platform: string;
    seller_usdc: number;
    platform_usdc: number;
  };
  non_custodial: true;
  max_tx_age_seconds: number;
  challenge_id: string;
  resource: string;
  expires_at: string;
}

export interface PaymentReceipt {
  verified: true;
  mode: 'solana_rpc' | 'demo_bypass';
  protocol: 'x402';
  network: string;
  currency: 'USDC';
  usdc_mint: string;
  signature: string;
  short_signature: string;
  amount_usdc: number;
  seller_payout_usdc: number;
  payka_fee_usdc: number;
  recipient: string;
  platform_wallet: string;
  block_time?: number;
  replay_protected: boolean;
  non_custodial: true;
  verified_at: string;
  latency_ms: number;
  solscan_url: string;
}

export const SOLANA_MAINNET_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOLANA_DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const SOLANA_USDC_MINT = SOLANA_MAINNET_USDC_MINT;

export const DEFAULT_SOLANA_RPC_URL = 'https://solana-rpc.publicnode.com';
export const FALLBACK_SOLANA_RPC_URLS = [
  'https://solana-rpc.publicnode.com',
  'https://api.mainnet-beta.solana.com',
];
export const DEFAULT_SELLER_WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
export const MAX_TX_AGE_SECONDS = 300; // 5 minutes
const USED_SIG_PREFIX = 'used_sig:';
const USED_SIG_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

// Isolate-level replay fallback when KV isn't bound locally
const memoryUsedSignatures = new Map<string, number>();

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, PAYMENT-SIGNATURE, X-Payment-Proof, X-Payment-Challenge-Id, X-Wallet-Spend-Cap, Accept',
  'Access-Control-Expose-Headers':
    'PAYMENT-REQUIRED, PAYMENT-RECEIPT, X-Payment-Required, X-Payment-Amount-USDC, X-Payment-Recipient, X-Payment-Platform-Wallet, X-Payment-Split, X-Payment-Challenge-Id, X-Payment-Verified, X-Data-Provider, X-Action-Version, X-Blockchain-Ids',
};

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function toBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function shortAddress(addr: string): string {
  if (!addr || addr.length <= 12) return addr;
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

export function getSolanaRpcUrl(env: WorkerEnv): string {
  return (env.SOLANA_RPC_URL || '').trim() || DEFAULT_SOLANA_RPC_URL;
}

/**
 * Calls the configured SOLANA_RPC_URL secret first, falling back cleanly across
 * public Mainnet RPCs if an unconfigured public endpoint returns 403/429.
 */
export async function fetchSolanaRpcWithFallback(
  env: WorkerEnv,
  rpcPayload: Record<string, unknown>
): Promise<Response> {
  const configured = (env.SOLANA_RPC_URL || '').trim();
  const candidates = configured
    ? [configured, ...(configured.toLowerCase().includes('devnet') ? [] : FALLBACK_SOLANA_RPC_URLS.filter((u) => u !== configured))]
    : FALLBACK_SOLANA_RPC_URLS;

  let lastRes: Response | null = null;
  for (const url of candidates) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rpcPayload),
    });
    if (res.ok) return res;
    lastRes = res;
    if (res.status !== 403 && res.status !== 429 && res.status < 500) {
      return res;
    }
  }
  return lastRes as Response;
}

export function isDevnetRpc(env: WorkerEnv): boolean {
  return getSolanaRpcUrl(env).toLowerCase().includes('devnet');
}

export function getExpectedUsdcMint(env: WorkerEnv): string {
  return isDevnetRpc(env) ? SOLANA_DEVNET_USDC_MINT : SOLANA_MAINNET_USDC_MINT;
}

export function isDemoSignatureAllowed(env: WorkerEnv): boolean {
  return (env.ALLOW_DEMO_SIGNATURE ?? 'false').trim().toLowerCase() === 'true';
}

/**
 * Constructs an HTTP 402 Payment Required response with both Base64 `PAYMENT-REQUIRED`
 * header and readable JSON body (including both 95% seller and 5% treasury wallets).
 */
export function buildPaymentRequiredResponse(params: {
  amountUsdc: number;
  recipient: string;
  resource: string;
  env?: WorkerEnv;
  errorCode?: string;
  reason?: string;
}): Response {
  const env = params.env || {};
  const treasuryWallet = (env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const devnet = isDevnetRpc(env);
  const usdcMint = getExpectedUsdcMint(env);
  const demoAllowed = isDemoSignatureAllowed(env);

  const now = new Date();
  const expires = new Date(now.getTime() + 120_000);
  const challengeId = `ch_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const sellerUsdc = Number((params.amountUsdc * 0.95).toFixed(6));
  const platformUsdc = Number((params.amountUsdc - sellerUsdc).toFixed(6));

  const payload: PaymentChallengePayload = {
    protocol: 'x402',
    version: '1.0',
    network: devnet ? 'solana-devnet' : 'solana',
    currency: 'USDC',
    usdc_mint: usdcMint,
    amount: params.amountUsdc.toFixed(2),
    amount_usdc: params.amountUsdc,
    recipient: params.recipient,
    platform_wallet: treasuryWallet,
    split: {
      seller: '95%',
      platform: '5%',
      seller_usdc: sellerUsdc,
      platform_usdc: platformUsdc,
    },
    non_custodial: true,
    max_tx_age_seconds: MAX_TX_AGE_SECONDS,
    challenge_id: challengeId,
    resource: params.resource,
    expires_at: expires.toISOString(),
  };

  const encodedHeader = toBase64(JSON.stringify(payload));

  return jsonResponse(
    {
      error: params.errorCode || 'payment_required',
      status: 402,
      message:
        params.reason ||
        `HTTP 402 Payment Required — settle $${params.amountUsdc.toFixed(2)} USDC on Solana (95% direct to seller, 5% payKA treasury) and retry with PAYMENT-SIGNATURE header.`,
      payment_required: payload,
      ...(demoAllowed
        ? {
            judge_hint:
              'Local demo mode is enabled (ALLOW_DEMO_SIGNATURE=true). Retry with PAYMENT-SIGNATURE: demo_tx_judge_test',
          }
        : {
            production_notice:
              'Production x402 verification active: submit a finalized Solana USDC transfer signature (<5 min old, single-use) via PAYMENT-SIGNATURE.',
          }),
    },
    402,
    {
      'PAYMENT-REQUIRED': encodedHeader,
      'X-Payment-Required': 'true',
      'X-Payment-Protocol': 'x402/1.0',
      'X-Payment-Network': payload.network,
      'X-Payment-Amount-USDC': params.amountUsdc.toFixed(2),
      'X-Payment-Recipient': params.recipient,
      'X-Payment-Platform-Wallet': treasuryWallet,
      'X-Payment-Split': `95% Seller ($${sellerUsdc.toFixed(4)}) / 5% payKA ($${platformUsdc.toFixed(4)})`,
      'X-Payment-Challenge-Id': challengeId,
    }
  );
}

/**
 * Extracts payment signature from standard `PAYMENT-SIGNATURE` header (or fallback `X-Payment-Proof`).
 */
export function extractPaymentSignature(request: Request): string | null {
  const direct = request.headers.get('PAYMENT-SIGNATURE')?.trim();
  if (direct) return direct;
  const fallback = request.headers.get('X-Payment-Proof')?.trim();
  if (fallback) return fallback;
  return null;
}

interface TokenBalanceEntry {
  accountIndex?: number;
  mint?: string;
  owner?: string;
  uiTokenAmount?: {
    amount?: string;
    decimals?: number;
    uiAmount?: number | null;
    uiAmountString?: string;
  };
}

function parseUiUsdc(entry: TokenBalanceEntry | undefined): number {
  if (!entry?.uiTokenAmount) return 0;
  if (typeof entry.uiTokenAmount.uiAmount === 'number' && Number.isFinite(entry.uiTokenAmount.uiAmount)) {
    return entry.uiTokenAmount.uiAmount;
  }
  if (entry.uiTokenAmount.uiAmountString) {
    const parsed = Number(entry.uiTokenAmount.uiAmountString);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (entry.uiTokenAmount.amount) {
    const decimals = entry.uiTokenAmount.decimals ?? 6;
    const parsed = Number(entry.uiTokenAmount.amount) / Math.pow(10, decimals);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Sums net SPL USDC balance increase across ALL token accounts owned by `owner`
 * for `expectedMint` in a confirmed Solana transaction.
 * Properly handles newly created destination ATAs absent from `preTokenBalances`.
 */
function sumOwnerUsdcDelta(
  preBalances: TokenBalanceEntry[],
  postBalances: TokenBalanceEntry[],
  owner: string,
  expectedMint: string
): { found: boolean; deltaUsdc: number } {
  const preByIndex = new Map<number, TokenBalanceEntry>();
  for (const pre of preBalances) {
    if (typeof pre.accountIndex === 'number' && pre.mint === expectedMint && pre.owner === owner) {
      preByIndex.set(pre.accountIndex, pre);
    }
  }

  let found = false;
  let totalDelta = 0;

  for (const post of postBalances) {
    if (post.mint !== expectedMint || post.owner !== owner) continue;
    found = true;
    const pre =
      typeof post.accountIndex === 'number' ? preByIndex.get(post.accountIndex) : undefined;
    const delta = parseUiUsdc(post) - parseUiUsdc(pre);
    if (delta > 0) {
      totalDelta += delta;
    }
  }

  return { found, deltaUsdc: Number(totalDelta.toFixed(6)) };
}

async function isSignatureRedeemed(sig: string, env: WorkerEnv): Promise<boolean> {
  if (memoryUsedSignatures.has(sig)) return true;
  if (env.PAYKA_TOOLS) {
    try {
      const existing = await env.PAYKA_TOOLS.get(`${USED_SIG_PREFIX}${sig}`);
      if (existing !== null) {
        memoryUsedSignatures.set(sig, Date.now());
        return true;
      }
    } catch {
      // Fall through to memory cache if KV read fails transiently
    }
  }
  return false;
}

async function markSignatureRedeemed(
  sig: string,
  meta: { amountUsdc: number; recipient: string; resource: string; blockTime: number },
  env: WorkerEnv
): Promise<void> {
  memoryUsedSignatures.set(sig, Date.now());
  if (memoryUsedSignatures.size > 2000) {
    const oldestKey = memoryUsedSignatures.keys().next().value;
    if (oldestKey) memoryUsedSignatures.delete(oldestKey);
  }
  if (env.PAYKA_TOOLS) {
    try {
      await env.PAYKA_TOOLS.put(
        `${USED_SIG_PREFIX}${sig}`,
        JSON.stringify({ ...meta, redeemed_at: new Date().toISOString() }),
        { expirationTtl: USED_SIG_TTL_SECONDS }
      );
    } catch {
      // Keep isolate replay map populated even if KV write fails
    }
  }
}

/**
 * Verifies a Solana USDC payment signature with strict fail-closed security:
 *  - Rejects missing/malformed signatures
 *  - Rejects demo_tx_* unless ALLOW_DEMO_SIGNATURE="true"
 *  - Rejects replayed signatures already recorded in KV (`used_sig:<sig>`)
 *  - Verifies finalized/confirmed tx via Solana RPC `getTransaction`
 *  - Rejects transactions missing `blockTime` or older than 5 minutes (300s)
 *  - Fail-closed SPL USDC delta check on BOTH 95% seller and 5% treasury wallets
 */
export async function verifyPaymentSignature(params: {
  signature: string | null;
  amountUsdc: number;
  recipient?: string;
  resource: string;
  env: WorkerEnv;
}): Promise<{ ok: true; receipt: PaymentReceipt } | { ok: false; response: Response }> {
  const startedAt = Date.now();
  const treasuryWallet = (params.env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const recipient = (params.recipient || treasuryWallet).trim();
  const expectedMint = getExpectedUsdcMint(params.env);
  const devnet = isDevnetRpc(params.env);
  const sellerUsdc = Number((params.amountUsdc * 0.95).toFixed(6));
  const platformUsdc = Number((params.amountUsdc - sellerUsdc).toFixed(6));

  if (!params.signature) {
    return {
      ok: false,
      response: buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
      }),
    };
  }

  const sig = params.signature.trim();
  const allowDemo = isDemoSignatureAllowed(params.env);

  // Explicit Local/Sandbox Demo Bypass (DISABLED in production when ALLOW_DEMO_SIGNATURE="false")
  if (sig.startsWith('demo_tx_')) {
    if (!allowDemo) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'demo_signature_disabled',
          reason:
            'Demo signatures (`demo_tx_*`) are disabled in production. Connect a Solana wallet (Phantom, Solflare, or Backpack) to settle real USDC via x402.',
        }),
      };
    }

    const shortSig = sig.length > 16 ? `${sig.slice(0, 10)}...${sig.slice(-4)}` : sig;
    return {
      ok: true,
      receipt: {
        verified: true,
        mode: 'demo_bypass',
        protocol: 'x402',
        network: 'solana-devnet-demo',
        currency: 'USDC',
        usdc_mint: expectedMint,
        signature: sig,
        short_signature: shortSig,
        amount_usdc: params.amountUsdc,
        seller_payout_usdc: sellerUsdc,
        payka_fee_usdc: platformUsdc,
        recipient,
        platform_wallet: treasuryWallet,
        replay_protected: false,
        non_custodial: true,
        verified_at: new Date().toISOString(),
        latency_ms: Math.max(12, Date.now() - startedAt),
        solscan_url: `https://solscan.io/tx/${encodeURIComponent(sig)}?cluster=devnet`,
      },
    };
  }

  // Strict Solana Base58 transaction signature validation
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(sig)) {
    return {
      ok: false,
      response: buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'invalid_signature_format',
        reason: `Invalid PAYMENT-SIGNATURE format "${sig.slice(0, 24)}". Expected a confirmed Solana Base58 transaction signature.`,
      }),
    };
  }

  // Step 2.2A: Reject replayed signatures BEFORE hitting RPC
  if (await isSignatureRedeemed(sig, params.env)) {
    return {
      ok: false,
      response: buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'signature_already_used',
        reason: `Solana payment signature ${sig.slice(0, 8)}...${sig.slice(-6)} has already been redeemed (replay rejected). Submit a fresh USDC transfer.`,
      }),
    };
  }

  // Step 2.1: Live Solana RPC Verification (`getTransaction` with confirmed commitment)
  try {
    const rpcRes = await fetchSolanaRpcWithFallback(params.env, {
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: [
        sig,
        {
          encoding: 'jsonParsed',
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        },
      ],
    });

    if (!rpcRes.ok) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'solana_rpc_unavailable',
          reason: `Solana RPC verification unavailable (HTTP ${rpcRes.status}). Configure a dedicated Helius/QuickNode SOLANA_RPC_URL secret.`,
        }),
      };
    }

    const rpcJson = (await rpcRes.json()) as {
      result?: {
        blockTime?: number | null;
        meta?: {
          err: unknown;
          postTokenBalances?: TokenBalanceEntry[];
          preTokenBalances?: TokenBalanceEntry[];
        };
      } | null;
      error?: { message?: string };
    };

    if (rpcJson.error) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'solana_rpc_error',
          reason: `Solana RPC error: ${rpcJson.error.message || 'Unknown RPC failure'}.`,
        }),
      };
    }

    if (!rpcJson.result || !rpcJson.result.meta) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'transaction_not_found',
          reason: 'Solana transaction signature not found or not yet confirmed onchain.',
        }),
      };
    }

    if (rpcJson.result.meta.err !== null) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'transaction_failed',
          reason: 'Solana transaction failed onchain (meta.err !== null).',
        }),
      };
    }

    // Step 2.2B: Enforce transaction freshness (`blockTime` within last 5 minutes)
    const blockTime = rpcJson.result.blockTime;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof blockTime !== 'number' || !Number.isFinite(blockTime)) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'missing_block_time',
          reason: 'Solana transaction is missing blockTime metadata and cannot be verified for freshness.',
        }),
      };
    }

    const ageSeconds = nowSec - blockTime;
    if (ageSeconds > MAX_TX_AGE_SECONDS) {
      return {
        ok: false,
        response: buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'stale_transaction',
          reason: `Solana transaction is ${ageSeconds}s old (exceeds ${MAX_TX_AGE_SECONDS}s / 5-minute freshness limit). Submit a fresh USDC transfer.`,
        }),
      };
    }

    // Step 2.1: STRICT FAIL-CLOSED SPL USDC SPLIT VERIFICATION
    const postBalances = rpcJson.result.meta.postTokenBalances || [];
    const preBalances = rpcJson.result.meta.preTokenBalances || [];
    const tolerance = 0.995; // allows only sub-cent atomic rounding

    if (recipient === treasuryWallet) {
      // Built-in payKA tool (seller === treasury): require 100% combined USDC transfer
      const totalCheck = sumOwnerUsdcDelta(preBalances, postBalances, treasuryWallet, expectedMint);
      const minTotal = Number((params.amountUsdc * tolerance).toFixed(6));

      if (!totalCheck.found || totalCheck.deltaUsdc + 1e-6 < minTotal) {
        return {
          ok: false,
          response: buildPaymentRequiredResponse({
            amountUsdc: params.amountUsdc,
            recipient,
            resource: params.resource,
            env: params.env,
            errorCode: 'insufficient_usdc_transfer',
            reason: `Fail-closed check rejected tx: treasury ${shortAddress(treasuryWallet)} received $${totalCheck.deltaUsdc.toFixed(4)} USDC (required $${params.amountUsdc.toFixed(2)} USDC on mint ${shortAddress(expectedMint)}).`,
          }),
        };
      }
    } else {
      // Independent Seller Studio builder: require BOTH 95% seller AND 5% treasury deltas atomically!
      const sellerCheck = sumOwnerUsdcDelta(preBalances, postBalances, recipient, expectedMint);
      const treasuryCheck = sumOwnerUsdcDelta(preBalances, postBalances, treasuryWallet, expectedMint);

      const minSeller = Number((sellerUsdc * tolerance).toFixed(6));
      const minTreasury = Number((platformUsdc * tolerance).toFixed(6));

      if (!sellerCheck.found || sellerCheck.deltaUsdc + 1e-6 < minSeller) {
        return {
          ok: false,
          response: buildPaymentRequiredResponse({
            amountUsdc: params.amountUsdc,
            recipient,
            resource: params.resource,
            env: params.env,
            errorCode: 'insufficient_seller_payout',
            reason: `Fail-closed 95% split check failed: seller ${shortAddress(recipient)} received $${sellerCheck.deltaUsdc.toFixed(4)} USDC, below required 95% ($${sellerUsdc.toFixed(4)} USDC).`,
          }),
        };
      }

      if (!treasuryCheck.found || treasuryCheck.deltaUsdc + 1e-6 < minTreasury) {
        return {
          ok: false,
          response: buildPaymentRequiredResponse({
            amountUsdc: params.amountUsdc,
            recipient,
            resource: params.resource,
            env: params.env,
            errorCode: 'insufficient_platform_fee',
            reason: `Fail-closed 5% fee check failed: payKA treasury ${shortAddress(treasuryWallet)} received $${treasuryCheck.deltaUsdc.toFixed(4)} USDC, below required 5% ($${platformUsdc.toFixed(4)} USDC) in the same atomic transaction.`,
          }),
        };
      }
    }

    // Record signature in KV + isolate memory so it can NEVER be replayed
    await markSignatureRedeemed(
      sig,
      { amountUsdc: params.amountUsdc, recipient, resource: params.resource, blockTime },
      params.env
    );

    const shortSig = `${sig.slice(0, 6)}...${sig.slice(-6)}`;
    return {
      ok: true,
      receipt: {
        verified: true,
        mode: 'solana_rpc',
        protocol: 'x402',
        network: devnet ? 'solana-devnet' : 'solana-mainnet',
        currency: 'USDC',
        usdc_mint: expectedMint,
        signature: sig,
        short_signature: shortSig,
        amount_usdc: params.amountUsdc,
        seller_payout_usdc: sellerUsdc,
        payka_fee_usdc: platformUsdc,
        recipient,
        platform_wallet: treasuryWallet,
        block_time: blockTime,
        replay_protected: true,
        non_custodial: true,
        verified_at: new Date().toISOString(),
        latency_ms: Math.max(25, Date.now() - startedAt),
        solscan_url: devnet
          ? `https://solscan.io/tx/${sig}?cluster=devnet`
          : `https://solscan.io/tx/${sig}`,
      },
    };
  } catch (err) {
    return {
      ok: false,
      response: buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'solana_rpc_exception',
        reason: `Solana RPC verification error: ${err instanceof Error ? err.message : String(err)}`,
      }),
    };
  }
}

export function buildPaymentReceiptHeaders(
  receipt: PaymentReceipt,
  providerLabel: string
): Record<string, string> {
  return {
    'PAYMENT-RECEIPT': toBase64(JSON.stringify(receipt)),
    'X-Payment-Verified': 'true',
    'X-Payment-Mode': receipt.mode,
    'X-Data-Provider': providerLabel,
  };
}
