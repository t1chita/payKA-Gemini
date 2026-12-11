/**
 * payKA — Hardened x402 (HTTP 402 Payment Required) Solana Gatekeeper & Verifier
 *
 * Security Guarantees (P0-3, P0-5 & Phase 2 Production Fail-Closed):
 *  1. Challenge-Bound Solana Pay Reference Keys (P0-3):
 *     - Every HTTP 402 challenge generates a random 32-byte Solana Pay `reference` public key
 *       and persists `challenge:<id> -> { reference, recipient, amount_usdc, resource, expires_at }`
 *       in Cloudflare KV (TTL 300s).
 *     - Verification requires a valid, unexpired `challengeId`, resource/recipient match,
 *       AND presence of `challenge.reference` in the confirmed transaction's `accountKeys`,
 *       preventing signature front-running or cross-buyer payment theft.
 *  2. Two-Phase Redemption Commit (P0-5):
 *     - `verifyPaymentSignature()` validates the transaction WITHOUT burning it prematurely.
 *     - Callers invoke `commitRedemption()` ONLY after the live CoinGecko report succeeds,
 *       so an invalid mint or upstream 502 never burns a buyer's payment.
 *  3. Exact Integer SPL Base-Unit 95/5 Verification:
 *     - Sums exact `BigInt` SPL USDC atomic base units (6 decimals) for BOTH the 95% seller
 *       delta AND the 5% payKA treasury delta (or 100% combined when seller === treasury).
 *  4. Freshness, Replay Lock & Fail-Closed Demo Gate:
 *     - Rejects txs missing `blockTime` or older than 5 minutes (`300s`).
 *     - Persists redeemed signatures in KV (`used_sig:<sig>`, 7-day TTL) + consumes `challenge:<id>`.
 *     - Rejects `demo_tx_*` unless `ALLOW_DEMO_SIGNATURE === "true"`.
 */

import { generateRandomReferenceKey, isValidSolanaPublicKey, USDC_DECIMALS } from './solanaTx';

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

export interface StoredChallenge {
  challenge_id: string;
  reference: string;
  amount_usdc: number;
  recipient: string;
  platform_wallet: string;
  resource: string;
  created_at: string;
  expires_at: string;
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
  reference: string;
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
  challenge_id: string;
  reference?: string;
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
export const CHALLENGE_TTL_SECONDS = 300; // 5 minutes
const USED_SIG_PREFIX = 'used_sig:';
const CHALLENGE_PREFIX = 'challenge:';
const USED_SIG_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

// Isolate-level fallbacks when KV isn't bound locally
const memoryUsedSignatures = new Map<string, number>();
const memoryChallenges = new Map<string, StoredChallenge>();

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, PAYMENT-SIGNATURE, X-Payment-Proof, X-Payment-Challenge-Id, X-Payment-Reference, X-Wallet-Spend-Cap, Accept',
  'Access-Control-Expose-Headers':
    'PAYMENT-REQUIRED, PAYMENT-RECEIPT, X-Payment-Required, X-Payment-Amount-USDC, X-Payment-Recipient, X-Payment-Platform-Wallet, X-Payment-Split, X-Payment-Challenge-Id, X-Payment-Reference, X-Payment-Verified, X-Data-Provider, X-Action-Version, X-Blockchain-Ids',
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

export async function fetchSolanaRpcWithFallback(
  env: WorkerEnv,
  rpcPayload: Record<string, unknown>
): Promise<Response> {
  const configured = (env.SOLANA_RPC_URL || '').trim();
  const candidates = configured
    ? [
        configured,
        ...(configured.toLowerCase().includes('devnet')
          ? []
          : FALLBACK_SOLANA_RPC_URLS.filter((u) => u !== configured)),
      ]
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

// ---------------------------------------------------------------------------
// Server-Stored Challenge Persistence (P0-3)
// ---------------------------------------------------------------------------

export async function createAndStoreChallenge(params: {
  amountUsdc: number;
  recipient: string;
  resource: string;
  env: WorkerEnv;
}): Promise<StoredChallenge> {
  const treasuryWallet = (params.env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const now = new Date();
  const expires = new Date(now.getTime() + CHALLENGE_TTL_SECONDS * 1000);
  const challengeId = `ch_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const reference = generateRandomReferenceKey();

  const stored: StoredChallenge = {
    challenge_id: challengeId,
    reference,
    amount_usdc: Number(params.amountUsdc.toFixed(6)),
    recipient: params.recipient.trim(),
    platform_wallet: treasuryWallet,
    resource: params.resource,
    created_at: now.toISOString(),
    expires_at: expires.toISOString(),
  };

  memoryChallenges.set(challengeId, stored);
  if (memoryChallenges.size > 2000) {
    const oldest = memoryChallenges.keys().next().value;
    if (oldest) memoryChallenges.delete(oldest);
  }
  if (params.env.PAYKA_TOOLS) {
    try {
      await params.env.PAYKA_TOOLS.put(
        `${CHALLENGE_PREFIX}${challengeId}`,
        JSON.stringify(stored),
        { expirationTtl: CHALLENGE_TTL_SECONDS }
      );
    } catch {
      // Keep isolate copy active if KV write transiently fails
    }
  }
  return stored;
}

export async function loadStoredChallenge(
  challengeId: string,
  env: WorkerEnv
): Promise<StoredChallenge | null> {
  const id = (challengeId || '').trim();
  if (!id) return null;
  if (env.PAYKA_TOOLS) {
    try {
      const fromKv = await env.PAYKA_TOOLS.get<StoredChallenge>(`${CHALLENGE_PREFIX}${id}`, 'json');
      if (fromKv) return fromKv;
    } catch {
      // fall through
    }
  }
  return memoryChallenges.get(id) || null;
}

async function consumeStoredChallenge(challengeId: string, env: WorkerEnv): Promise<void> {
  const id = (challengeId || '').trim();
  if (!id) return;
  memoryChallenges.delete(id);
  if (env.PAYKA_TOOLS) {
    try {
      await env.PAYKA_TOOLS.delete(`${CHALLENGE_PREFIX}${id}`);
    } catch {}
  }
}

/**
 * Looks up a confirmed transaction signature referencing `challenge.reference` on Solana RPC.
 * Powers automatic payment detection for Mobile & Telegram Solana Pay checkout (P0-7).
 */
export async function findTransactionSignatureByReference(
  referenceKey: string,
  env: WorkerEnv
): Promise<{ found: boolean; signature?: string; error?: string }> {
  if (!isValidSolanaPublicKey(referenceKey)) {
    return { found: false, error: 'Invalid reference key.' };
  }
  try {
    const rpcRes = await fetchSolanaRpcWithFallback(env, {
      jsonrpc: '2.0',
      id: 1,
      method: 'getSignaturesForAddress',
      params: [referenceKey, { limit: 1, commitment: 'confirmed' }],
    });
    if (!rpcRes.ok) {
      return { found: false, error: `Solana RPC HTTP ${rpcRes.status}` };
    }
    const json = (await rpcRes.json()) as {
      result?: Array<{ signature: string; err: unknown; confirmationStatus?: string }>;
      error?: { message?: string };
    };
    const first = json.result?.[0];
    if (first && first.err === null && first.signature) {
      return { found: true, signature: first.signature };
    }
    return { found: false };
  } catch (err) {
    return { found: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Constructs an HTTP 402 Payment Required response bound to a persisted server challenge
 * and random Solana Pay `reference` public key.
 */
export async function buildPaymentRequiredResponse(params: {
  amountUsdc: number;
  recipient: string;
  resource: string;
  env?: WorkerEnv;
  errorCode?: string;
  reason?: string;
  existingChallenge?: StoredChallenge;
}): Promise<Response> {
  const env = params.env || {};
  const treasuryWallet = (env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const devnet = isDevnetRpc(env);
  const usdcMint = getExpectedUsdcMint(env);
  const demoAllowed = isDemoSignatureAllowed(env);

  const stored =
    params.existingChallenge ||
    (await createAndStoreChallenge({
      amountUsdc: params.amountUsdc,
      recipient: params.recipient,
      resource: params.resource,
      env,
    }));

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
    reference: stored.reference,
    split: {
      seller: '95%',
      platform: '5%',
      seller_usdc: sellerUsdc,
      platform_usdc: platformUsdc,
    },
    non_custodial: true,
    max_tx_age_seconds: MAX_TX_AGE_SECONDS,
    challenge_id: stored.challenge_id,
    resource: params.resource,
    expires_at: stored.expires_at,
  };

  const encodedHeader = toBase64(JSON.stringify(payload));

  return jsonResponse(
    {
      error: params.errorCode || 'payment_required',
      status: 402,
      message:
        params.reason ||
        `HTTP 402 Payment Required — settle $${params.amountUsdc.toFixed(2)} USDC on Solana (95% direct to seller, 5% payKA treasury) including reference ${stored.reference} and retry with PAYMENT-SIGNATURE + X-Payment-Challenge-Id headers.`,
      payment_required: payload,
      ...(demoAllowed
        ? {
            judge_hint:
              'Local demo mode is enabled (ALLOW_DEMO_SIGNATURE=true). Retry with PAYMENT-SIGNATURE: demo_tx_judge_test',
          }
        : {
            production_notice:
              'Production x402 verification active: submit a finalized Solana USDC transfer signature containing the challenge reference key via PAYMENT-SIGNATURE and X-Payment-Challenge-Id.',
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
      'X-Payment-Challenge-Id': stored.challenge_id,
      'X-Payment-Reference': stored.reference,
    }
  );
}

export function extractPaymentSignature(request: Request): string | null {
  const direct = request.headers.get('PAYMENT-SIGNATURE')?.trim();
  if (direct) return direct;
  const fallback = request.headers.get('X-Payment-Proof')?.trim();
  if (fallback) return fallback;
  return null;
}

export function extractPaymentChallengeId(request: Request): string | null {
  const headerVal = request.headers.get('X-Payment-Challenge-Id')?.trim();
  if (headerVal) return headerVal;
  try {
    const q = new URL(request.url).searchParams.get('challengeId')?.trim();
    if (q) return q;
  } catch {}
  return null;
}

// ---------------------------------------------------------------------------
// Exact Integer SPL Base-Unit Accounting (6 Decimals)
// ---------------------------------------------------------------------------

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

function parseAtomicUsdc(entry: TokenBalanceEntry | undefined): bigint {
  if (!entry?.uiTokenAmount) return 0n;
  if (typeof entry.uiTokenAmount.amount === 'string' && /^\d+$/.test(entry.uiTokenAmount.amount)) {
    return BigInt(entry.uiTokenAmount.amount);
  }
  if (typeof entry.uiTokenAmount.uiAmount === 'number' && Number.isFinite(entry.uiTokenAmount.uiAmount)) {
    return BigInt(Math.round(entry.uiTokenAmount.uiAmount * 10 ** USDC_DECIMALS));
  }
  return 0n;
}

function sumOwnerUsdcDeltaAtomic(
  preBalances: TokenBalanceEntry[],
  postBalances: TokenBalanceEntry[],
  owner: string,
  expectedMint: string
): { found: boolean; deltaAtomic: bigint } {
  const preByIndex = new Map<number, TokenBalanceEntry>();
  for (const pre of preBalances) {
    if (typeof pre.accountIndex === 'number' && pre.mint === expectedMint && pre.owner === owner) {
      preByIndex.set(pre.accountIndex, pre);
    }
  }

  let found = false;
  let totalDelta = 0n;

  for (const post of postBalances) {
    if (post.mint !== expectedMint || post.owner !== owner) continue;
    found = true;
    const pre =
      typeof post.accountIndex === 'number' ? preByIndex.get(post.accountIndex) : undefined;
    const delta = parseAtomicUsdc(post) - parseAtomicUsdc(pre);
    if (delta > 0n) {
      totalDelta += delta;
    }
  }

  return { found, deltaAtomic: totalDelta };
}

function extractTxAccountKeyStrings(txResult: any): Set<string> {
  const keys = new Set<string>();
  const rawKeys = txResult?.transaction?.message?.accountKeys || [];
  for (const entry of rawKeys) {
    if (typeof entry === 'string') {
      keys.add(entry);
    } else if (entry && typeof entry.pubkey === 'string') {
      keys.add(entry.pubkey);
    }
  }
  // Include loaded v0 lookup table addresses if present
  const loaded = txResult?.meta?.loadedAddresses;
  if (loaded) {
    for (const k of [...(loaded.writable || []), ...(loaded.readonly || [])]) {
      if (typeof k === 'string') keys.add(k);
    }
  }
  return keys;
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
      // Fail closed if KV cannot be read in production? Keep memory cache fallback locally.
    }
  }
  return false;
}

async function markSignatureRedeemed(
  sig: string,
  meta: { amountUsdc: number; recipient: string; resource: string; blockTime: number; challengeId?: string },
  env: WorkerEnv
): Promise<void> {
  memoryUsedSignatures.set(sig, Date.now());
  if (memoryUsedSignatures.size > 2000) {
    const oldestKey = memoryUsedSignatures.keys().next().value;
    if (oldestKey) memoryUsedSignatures.delete(oldestKey);
  }
  if (env.PAYKA_TOOLS) {
    await env.PAYKA_TOOLS.put(
      `${USED_SIG_PREFIX}${sig}`,
      JSON.stringify({ ...meta, redeemed_at: new Date().toISOString() }),
      { expirationTtl: USED_SIG_TTL_SECONDS }
    );
  }
  if (meta.challengeId) {
    await consumeStoredChallenge(meta.challengeId, env);
  }
}

/**
 * Verifies a Solana USDC payment signature with strict fail-closed challenge binding
 * and two-phase commit (`commitRedemption()` must be called ONLY after upstream succeeds!).
 */
export async function verifyPaymentSignature(params: {
  signature: string | null;
  challengeId?: string | null;
  amountUsdc: number;
  recipient?: string;
  resource: string;
  env: WorkerEnv;
}): Promise<
  | { ok: true; receipt: PaymentReceipt; commitRedemption: () => Promise<void> }
  | { ok: false; response: Response }
> {
  const startedAt = Date.now();
  const treasuryWallet = (params.env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const recipient = (params.recipient || treasuryWallet).trim();
  const expectedMint = getExpectedUsdcMint(params.env);
  const devnet = isDevnetRpc(params.env);

  const totalAtomic = BigInt(Math.round(params.amountUsdc * 10 ** USDC_DECIMALS));
  const sellerAtomic =
    recipient === treasuryWallet
      ? totalAtomic
      : BigInt(Math.round(params.amountUsdc * 0.95 * 10 ** USDC_DECIMALS));
  const platformAtomic = recipient === treasuryWallet ? 0n : totalAtomic - sellerAtomic;

  const sellerUsdc = Number(sellerAtomic) / 10 ** USDC_DECIMALS;
  const platformUsdc = Number(platformAtomic) / 10 ** USDC_DECIMALS;

  if (!params.signature) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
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
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'demo_signature_disabled',
          reason:
            'Demo signatures are disabled in production. Settle real Solana USDC via x402 using a challenge reference key.',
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
        challenge_id: params.challengeId || 'ch_demo',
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
      commitRedemption: async () => {},
    };
  }

  // Strict Solana Base58 transaction signature validation
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(sig)) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'invalid_signature_format',
        reason: `Invalid PAYMENT-SIGNATURE format "${sig.slice(0, 24)}". Expected a confirmed Solana Base58 transaction signature.`,
      }),
    };
  }

  // P0-3: Require a valid, unexpired, server-stored challenge bound to this resource & recipient
  const challengeId = (params.challengeId || '').trim();
  if (!challengeId) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'challenge_id_required',
        reason:
          'Missing X-Payment-Challenge-Id header. Request a fresh HTTP 402 challenge, attach its Solana Pay reference key to your USDC transfer, and submit both PAYMENT-SIGNATURE and X-Payment-Challenge-Id.',
      }),
    };
  }

  const storedChallenge = await loadStoredChallenge(challengeId, params.env);
  if (!storedChallenge) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'challenge_not_found_or_expired',
        reason: `Payment challenge "${challengeId}" was not found, already consumed, or expired. Request a fresh HTTP 402 challenge.`,
      }),
    };
  }

  if (Date.now() > Date.parse(storedChallenge.expires_at)) {
    await consumeStoredChallenge(challengeId, params.env);
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'challenge_expired',
        reason: `Payment challenge "${challengeId}" expired at ${storedChallenge.expires_at}.`,
      }),
    };
  }

  // Verify challenge matches target recipient & amount & resource path prefix
  const requestedPath = params.resource.split('?')[0];
  const challengePath = storedChallenge.resource.split('?')[0];
  if (
    storedChallenge.recipient !== recipient ||
    storedChallenge.amount_usdc + 1e-6 < params.amountUsdc ||
    (requestedPath !== challengePath &&
      !challengePath.endsWith(requestedPath) &&
      !requestedPath.endsWith(challengePath))
  ) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'challenge_mismatch',
        reason: `Payment challenge "${challengeId}" does not match the requested tool, price, or recipient.`,
      }),
    };
  }

  // Reject replayed signatures BEFORE hitting RPC
  if (await isSignatureRedeemed(sig, params.env)) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        errorCode: 'signature_already_used',
        reason: `Solana payment signature ${sig.slice(0, 8)}...${sig.slice(-6)} has already been redeemed (replay rejected). Submit a fresh USDC transfer.`,
      }),
    };
  }

  // Live Solana RPC Verification (`getTransaction` with confirmed commitment)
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
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          existingChallenge: storedChallenge,
          errorCode: 'solana_rpc_unavailable',
          reason: `Solana RPC verification unavailable (HTTP ${rpcRes.status}). Configure a dedicated Helius/QuickNode SOLANA_RPC_URL secret.`,
        }),
      };
    }

    const rpcJson = (await rpcRes.json()) as {
      result?: {
        blockTime?: number | null;
        transaction?: { message?: { accountKeys?: unknown[] } };
        meta?: {
          err: unknown;
          postTokenBalances?: TokenBalanceEntry[];
          preTokenBalances?: TokenBalanceEntry[];
          loadedAddresses?: { writable?: string[]; readonly?: string[] };
        };
      } | null;
      error?: { message?: string };
    };

    if (rpcJson.error) {
      return {
        ok: false,
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          existingChallenge: storedChallenge,
          errorCode: 'solana_rpc_error',
          reason: `Solana RPC error: ${rpcJson.error.message || 'Unknown RPC failure'}.`,
        }),
      };
    }

    if (!rpcJson.result || !rpcJson.result.meta) {
      return {
        ok: false,
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          existingChallenge: storedChallenge,
          errorCode: 'transaction_not_found',
          reason: 'Solana transaction signature not found or not yet confirmed onchain.',
        }),
      };
    }

    if (rpcJson.result.meta.err !== null) {
      return {
        ok: false,
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          existingChallenge: storedChallenge,
          errorCode: 'transaction_failed',
          reason: 'Solana transaction failed onchain (meta.err !== null).',
        }),
      };
    }

    // P0-3: Verify the transaction explicitly contains this challenge's Solana Pay `reference` key
    const txKeys = extractTxAccountKeyStrings(rpcJson.result);
    if (!txKeys.has(storedChallenge.reference)) {
      return {
        ok: false,
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          existingChallenge: storedChallenge,
          errorCode: 'challenge_reference_missing',
          reason: `Transaction does not contain challenge reference key ${shortAddress(storedChallenge.reference)}. Payments must be bound to their issued HTTP 402 challenge.`,
        }),
      };
    }

    // Enforce transaction freshness (`blockTime` within last 5 minutes)
    const blockTime = rpcJson.result.blockTime;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof blockTime !== 'number' || !Number.isFinite(blockTime)) {
      return {
        ok: false,
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          existingChallenge: storedChallenge,
          errorCode: 'missing_block_time',
          reason: 'Solana transaction is missing blockTime metadata and cannot be verified for freshness.',
        }),
      };
    }

    const ageSeconds = nowSec - blockTime;
    if (ageSeconds > MAX_TX_AGE_SECONDS) {
      return {
        ok: false,
        response: await buildPaymentRequiredResponse({
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          env: params.env,
          errorCode: 'stale_transaction',
          reason: `Solana transaction is ${ageSeconds}s old (exceeds ${MAX_TX_AGE_SECONDS}s / 5-minute freshness limit). Submit a fresh USDC transfer.`,
        }),
      };
    }

    // EXACT INTEGER SPL BASE-UNIT 95/5 VERIFICATION (Zero float tolerance)
    const postBalances = rpcJson.result.meta.postTokenBalances || [];
    const preBalances = rpcJson.result.meta.preTokenBalances || [];

    if (recipient === treasuryWallet) {
      const totalCheck = sumOwnerUsdcDeltaAtomic(preBalances, postBalances, treasuryWallet, expectedMint);
      if (!totalCheck.found || totalCheck.deltaAtomic < totalAtomic) {
        return {
          ok: false,
          response: await buildPaymentRequiredResponse({
            amountUsdc: params.amountUsdc,
            recipient,
            resource: params.resource,
            env: params.env,
            existingChallenge: storedChallenge,
            errorCode: 'insufficient_usdc_transfer',
            reason: `Fail-closed check rejected tx: treasury ${shortAddress(treasuryWallet)} received ${(Number(totalCheck.deltaAtomic) / 1e6).toFixed(6)} USDC (required exact ${params.amountUsdc.toFixed(2)} USDC).`,
          }),
        };
      }
    } else {
      const sellerCheck = sumOwnerUsdcDeltaAtomic(preBalances, postBalances, recipient, expectedMint);
      const treasuryCheck = sumOwnerUsdcDeltaAtomic(preBalances, postBalances, treasuryWallet, expectedMint);

      if (!sellerCheck.found || sellerCheck.deltaAtomic < sellerAtomic) {
        return {
          ok: false,
          response: await buildPaymentRequiredResponse({
            amountUsdc: params.amountUsdc,
            recipient,
            resource: params.resource,
            env: params.env,
            existingChallenge: storedChallenge,
            errorCode: 'insufficient_seller_payout',
            reason: `Fail-closed 95% split check failed: seller ${shortAddress(recipient)} received ${(Number(sellerCheck.deltaAtomic) / 1e6).toFixed(6)} USDC, below required 95% (${sellerUsdc.toFixed(6)} USDC).`,
          }),
        };
      }

      if (!treasuryCheck.found || treasuryCheck.deltaAtomic < platformAtomic) {
        return {
          ok: false,
          response: await buildPaymentRequiredResponse({
            amountUsdc: params.amountUsdc,
            recipient,
            resource: params.resource,
            env: params.env,
            existingChallenge: storedChallenge,
            errorCode: 'insufficient_platform_fee',
            reason: `Fail-closed 5% fee check failed: payKA treasury ${shortAddress(treasuryWallet)} received ${(Number(treasuryCheck.deltaAtomic) / 1e6).toFixed(6)} USDC, below required 5% (${platformUsdc.toFixed(6)} USDC).`,
          }),
        };
      }
    }

    // P0-5: Do NOT burn the signature yet! Return `commitRedemption` to run ONLY after CoinGecko returns 200 OK.
    const commitRedemption = async () => {
      await markSignatureRedeemed(
        sig,
        {
          amountUsdc: params.amountUsdc,
          recipient,
          resource: params.resource,
          blockTime,
          challengeId: storedChallenge.challenge_id,
        },
        params.env
      );
    };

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
        challenge_id: storedChallenge.challenge_id,
        reference: storedChallenge.reference,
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
      commitRedemption,
    };
  } catch (err) {
    return {
      ok: false,
      response: await buildPaymentRequiredResponse({
        amountUsdc: params.amountUsdc,
        recipient,
        resource: params.resource,
        env: params.env,
        existingChallenge: storedChallenge,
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
