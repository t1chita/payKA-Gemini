/**
 * payKA — Real Solana Wallet Standard + Injected Wallet Adapter (Phantom / Solflare / Backpack)
 *
 * - Discovers Wallet Standard wallets (`wallet-standard:register-wallet`) AND classic injected
 *   Solana providers (`window.phantom?.solana`, `window.solflare`, `window.backpack?.solana`).
 * - Fetches live onchain SPL USDC balances through the Worker's whitelisted `/api/v1/solana-rpc`.
 * - Constructs, signs, broadcasts, and confirms a real 2-instruction atomic SPL USDC transfer:
 *     Instruction A: 95% USDC -> Seller Associated Token Account (non-custodial direct payout)
 *     Instruction B:  5% USDC -> payKA Treasury Associated Token Account
 *   (Combined into 100% single transfer when sellerWallet === platformWallet.)
 */

const TOKEN_PROGRAM_ADDR = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ASSOCIATED_TOKEN_PROGRAM_ADDR = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const SYSTEM_PROGRAM_ADDR = '11111111111111111111111111111111';
const USDC_DECIMALS = 6;

const STANDARD_WALLETS = new Map();
let activeSession = null; // { id, name, kind, provider, account, publicKey }
let web3ModulePromise = null;

// Clean inline SVG brand emblems for Phantom, Solflare, Backpack & generic Solana Wallet Standard
export const WALLET_ICONS = {
  phantom: `<svg width="22" height="22" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#AB9FF2"/><path d="M25.6 16.4c0 5.3-4.6 9.1-10.3 9.1H9.8c-1.9 0-3.4-1.5-3.4-3.4 0-5.9 4.9-14.6 12.1-14.6 4.2 0 7.1 3.3 7.1 8.9Z" fill="#FFFDF8"/><circle cx="15.2" cy="15.5" r="1.7" fill="#1A1A1A"/><circle cx="20.4" cy="15.5" r="1.7" fill="#1A1A1A"/></svg>`,
  solflare: `<svg width="22" height="22" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#FC822B"/><path d="M16 6l6.2 7.5-6.2 4.1-6.2-4.1L16 6Zm0 13.4 6.2-4.1-6.2 10.7-6.2-10.7 6.2 4.1Z" fill="#FFFDF8"/></svg>`,
  backpack: `<svg width="22" height="22" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#E33E3F"/><path d="M12.5 10.5a3.5 3.5 0 0 1 7 0v1.5h1.8A2.7 2.7 0 0 1 24 14.7v8.6a2.7 2.7 0 0 1-2.7 2.7H10.7A2.7 2.7 0 0 1 8 23.3v-8.6a2.7 2.7 0 0 1 2.7-2.7h1.8v-1.5Zm2.2 1.5h2.6v-1.5a1.3 1.3 0 1 0-2.6 0V12Zm-2.5 5.2v2.4h7.6v-2.4h-7.6Z" fill="#FFFDF8"/></svg>`,
  standard: `<svg width="22" height="22" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#14F195"/><path d="M9 12.2 11.4 9.8h12.2l-2.4 2.4H9Zm0 5 2.4-2.4h12.2l-2.4 2.4H9Zm2.4 5L9 19.8h12.2l2.4 2.4H11.4Z" fill="#1A1A1A"/></svg>`,
};

/**
 * Initializes Wallet Standard discovery listener once in browser environments.
 */
function initWalletStandardDiscovery() {
  if (typeof window === 'undefined') return;
  if (window.__paykaWalletStandardInit) return;
  window.__paykaWalletStandardInit = true;

  const registerWallet = (wallet) => {
    if (!wallet || !wallet.name || !wallet.features) return;
    const hasSolana =
      Boolean(wallet.features['solana:signAndSendTransaction']) ||
      Boolean(wallet.features['solana:signTransaction']) ||
      (Array.isArray(wallet.chains) && wallet.chains.some((c) => String(c).startsWith('solana:')));
    if (!hasSolana) return;
    const key = wallet.name.toLowerCase().trim();
    STANDARD_WALLETS.set(key, wallet);
  };

  window.addEventListener('wallet-standard:register-wallet', (event) => {
    try {
      if (typeof event.detail === 'function') {
        event.detail({ register: registerWallet });
      }
    } catch {
      // ignore non-conforming extensions
    }
  });

  try {
    window.dispatchEvent(
      new CustomEvent('wallet-standard:app-ready', {
        detail: { register: registerWallet },
      })
    );
  } catch {
    // ignore
  }
}

initWalletStandardDiscovery();

export function shortSolanaKey(addr) {
  if (!addr || addr.length <= 12) return addr || '';
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

/**
 * Returns the catalog of supported wallets (Phantom, Solflare, Backpack + any Wallet Standard provider)
 * with live installation/detection status.
 */
export function discoverSolanaWallets() {
  initWalletStandardDiscovery();
  const w = typeof window !== 'undefined' ? window : {};

  const phantomStd = STANDARD_WALLETS.get('phantom');
  const solflareStd = STANDARD_WALLETS.get('solflare');
  const backpackStd = STANDARD_WALLETS.get('backpack');

  const phantomInjected = w.phantom?.solana?.isPhantom
    ? w.phantom.solana
    : w.solana?.isPhantom
    ? w.solana
    : null;
  const solflareInjected = w.solflare?.isSolflare
    ? w.solflare
    : w.solana?.isSolflare
    ? w.solana
    : null;
  const backpackInjected = w.backpack?.solana || w.xnft?.solana || null;

  const list = [
    {
      id: 'phantom',
      name: 'Phantom',
      iconHtml: WALLET_ICONS.phantom,
      installed: Boolean(phantomStd || phantomInjected),
      kind: phantomStd ? 'standard' : 'injected',
      provider: phantomStd || phantomInjected,
      installUrl: 'https://phantom.app/',
    },
    {
      id: 'solflare',
      name: 'Solflare',
      iconHtml: WALLET_ICONS.solflare,
      installed: Boolean(solflareStd || solflareInjected),
      kind: solflareStd ? 'standard' : 'injected',
      provider: solflareStd || solflareInjected,
      installUrl: 'https://solflare.com/',
    },
    {
      id: 'backpack',
      name: 'Backpack',
      iconHtml: WALLET_ICONS.backpack,
      installed: Boolean(backpackStd || backpackInjected),
      kind: backpackStd ? 'standard' : 'injected',
      provider: backpackStd || backpackInjected,
      installUrl: 'https://backpack.app/',
    },
  ];

  // Append any additional Wallet Standard wallets (e.g., Jupiter, Glow, Coinbase Wallet)
  for (const [key, stdWallet] of STANDARD_WALLETS.entries()) {
    if (key === 'phantom' || key === 'solflare' || key === 'backpack') continue;
    list.push({
      id: `std_${key.replace(/[^a-z0-9]/g, '_')}`,
      name: stdWallet.name,
      iconHtml: stdWallet.icon
        ? `<img src="${stdWallet.icon}" alt="" width="22" height="22" style="border-radius:6px;" />`
        : WALLET_ICONS.standard,
      installed: true,
      kind: 'standard',
      provider: stdWallet,
      installUrl: 'https://solana.com/ecosystem/explore?categories=wallet',
    });
  }

  return list;
}

export function getActiveWalletSession() {
  return activeSession;
}

/**
 * Connects a real Solana wallet (Wallet Standard or injected provider).
 */
export async function connectSolanaWallet(walletId) {
  const wallets = discoverSolanaWallets();
  const target = wallets.find((item) => item.id === walletId);
  if (!target) {
    throw new Error(`Wallet "${walletId}" not found.`);
  }
  if (!target.installed || !target.provider) {
    throw new Error(
      `${target.name} browser extension was not detected. Install ${target.name} (${target.installUrl}) or switch to Sandbox Demo Mode.`
    );
  }

  if (target.kind === 'standard') {
    const connectFeature = target.provider.features?.['standard:connect'];
    if (!connectFeature?.connect) {
      throw new Error(`${target.name} does not expose standard:connect.`);
    }
    const res = await connectFeature.connect();
    const accounts = res?.accounts || target.provider.accounts || [];
    const solAccount =
      accounts.find((a) => !a.chains || a.chains.some((c) => String(c).startsWith('solana:'))) ||
      accounts[0];
    if (!solAccount?.address) {
      throw new Error(`${target.name} returned no Solana account.`);
    }
    activeSession = {
      id: target.id,
      name: target.name,
      kind: 'standard',
      provider: target.provider,
      account: solAccount,
      publicKey: solAccount.address,
    };
    return {
      providerId: target.id,
      providerName: target.name,
      fullAddress: solAccount.address,
      shortAddress: shortSolanaKey(solAccount.address),
    };
  }

  // Legacy injected Solana provider (Phantom / Solflare / Backpack)
  const resp = await target.provider.connect();
  const pk = resp?.publicKey?.toBase58?.() || target.provider.publicKey?.toBase58?.();
  if (!pk) {
    throw new Error(`${target.name} connection approved without a public key.`);
  }
  activeSession = {
    id: target.id,
    name: target.name,
    kind: 'injected',
    provider: target.provider,
    account: null,
    publicKey: pk,
  };
  return {
    providerId: target.id,
    providerName: target.name,
    fullAddress: pk,
    shortAddress: shortSolanaKey(pk),
  };
}

/**
 * Disconnects the currently active real Solana wallet cleanly.
 */
export async function disconnectSolanaWallet() {
  if (!activeSession) return;
  try {
    if (activeSession.kind === 'standard') {
      await activeSession.provider.features?.['standard:disconnect']?.disconnect?.();
    } else if (typeof activeSession.provider?.disconnect === 'function') {
      await activeSession.provider.disconnect();
    }
  } catch {
    // ignore wallet disconnect errors
  }
  activeSession = null;
}

/**
 * Calls the Worker's whitelisted `/api/v1/solana-rpc` proxy so browser wallets avoid CORS
 * and never see any private Helius/QuickNode RPC API key.
 */
async function workerSolanaRpc(workerBaseUrl, method, params) {
  const res = await fetch(`${workerBaseUrl}/api/v1/solana-rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || json.message || `Solana RPC ${method} failed (HTTP ${res.status})`);
  }
  return json.result;
}

/**
 * Fetches live SPL USDC balance for a connected Solana wallet address.
 */
export async function fetchWalletUsdcBalance(workerBaseUrl, ownerAddress, usdcMint) {
  const result = await workerSolanaRpc(workerBaseUrl, 'getTokenAccountsByOwner', [
    ownerAddress,
    { mint: usdcMint },
    { encoding: 'jsonParsed' },
  ]);
  const accounts = result?.value || [];
  let total = 0;
  for (const acc of accounts) {
    const uiAmt = acc?.account?.data?.parsed?.info?.tokenAmount?.uiAmount;
    if (typeof uiAmt === 'number' && Number.isFinite(uiAmt)) {
      total += uiAmt;
    }
  }
  return Number(total.toFixed(4));
}

async function loadSolanaWeb3() {
  if (!web3ModulePromise) {
    web3ModulePromise = import('https://esm.sh/@solana/web3.js@1.98.0');
  }
  return web3ModulePromise;
}

function uint8ToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function bytesToBase58(bytes) {
  let digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += '1';
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]];
  return out;
}

function encodeTransferCheckedData(atomicAmountBigInt, decimals = USDC_DECIMALS) {
  const data = new Uint8Array(10);
  data[0] = 12; // SPL Token TransferChecked instruction opcode
  const view = new DataView(data.buffer);
  view.setBigUint64(1, atomicAmountBigInt, true);
  data[9] = decimals;
  return data;
}

function buildCreateAtaIdempotentIx(web3, payerPk, ataPk, ownerPk, mintPk) {
  const tokenProgramId = new web3.PublicKey(TOKEN_PROGRAM_ADDR);
  const assocProgramId = new web3.PublicKey(ASSOCIATED_TOKEN_PROGRAM_ADDR);
  const systemProgramId = new web3.PublicKey(SYSTEM_PROGRAM_ADDR);
  return new web3.TransactionInstruction({
    programId: assocProgramId,
    keys: [
      { pubkey: payerPk, isSigner: true, isWritable: true },
      { pubkey: ataPk, isSigner: false, isWritable: true },
      { pubkey: ownerPk, isSigner: false, isWritable: false },
      { pubkey: mintPk, isSigner: false, isWritable: false },
      { pubkey: systemProgramId, isSigner: false, isWritable: false },
      { pubkey: tokenProgramId, isSigner: false, isWritable: false },
    ],
    data: new Uint8Array([1]), // CreateIdempotent
  });
}

function buildTransferCheckedIx(web3, sourceAta, mintPk, destAta, ownerPk, atomicAmount, referenceKey) {
  const tokenProgramId = new web3.PublicKey(TOKEN_PROGRAM_ADDR);
  const keys = [
    { pubkey: sourceAta, isSigner: false, isWritable: true },
    { pubkey: mintPk, isSigner: false, isWritable: false },
    { pubkey: destAta, isSigner: false, isWritable: true },
    { pubkey: ownerPk, isSigner: true, isWritable: false },
  ];
  // P0-3: Attach server-issued Solana Pay challenge reference key as read-only AccountMeta
  if (referenceKey) {
    keys.push({ pubkey: new web3.PublicKey(referenceKey), isSigner: false, isWritable: false });
  }
  return new web3.TransactionInstruction({
    programId: tokenProgramId,
    keys,
    data: encodeTransferCheckedData(atomicAmount, USDC_DECIMALS),
  });
}

/**
 * Signs an arbitrary UTF-8 message with the connected Solana wallet (Ed25519) for owner-authenticated
 * Seller Studio operations such as PATCH /api/v1/plugins/:slug (P0-2).
 */
export async function signPlainMessage(message) {
  if (!activeSession) {
    throw new Error('Connect your Solana creator wallet first to sign this action.');
  }
  const msgBytes = new TextEncoder().encode(message);

  if (activeSession.kind === 'standard') {
    const feat = activeSession.provider.features?.['solana:signMessage'];
    if (!feat?.signMessage) {
      throw new Error(`${activeSession.name} does not support message signing.`);
    }
    const res = await feat.signMessage({
      account: activeSession.account,
      message: msgBytes,
    });
    const sig = res?.[0]?.signature;
    if (!sig) throw new Error('Wallet returned no message signature.');
    return typeof sig === 'string' ? sig : bytesToBase58(new Uint8Array(sig));
  }

  if (typeof activeSession.provider.signMessage === 'function') {
    const res = await activeSession.provider.signMessage(msgBytes, 'utf8');
    const sigBytes = res?.signature ? new Uint8Array(res.signature) : new Uint8Array(res);
    return bytesToBase58(sigBytes);
  }

  throw new Error(`${activeSession.name} does not expose signMessage.`);
}

/**
 * Builds, signs, sends, and confirms a real 2-instruction atomic SPL USDC transfer
 * (95% direct to seller wallet + 5% to payKA treasury) bound to `referenceKey` (P0-3).
 */
export async function signAndSendSplitUsdcTransfer({
  workerBaseUrl,
  usdcMint,
  sellerWallet,
  platformWallet,
  amountUsdc,
  sellerUsdc,
  platformUsdc,
  referenceKey = '',
  network = 'solana',
}) {
  if (!activeSession) {
    throw new Error('No Solana wallet connected. Open the Wallet dialog to connect Phantom, Solflare, or Backpack.');
  }

  const web3 = await loadSolanaWeb3();
  const payerPk = new web3.PublicKey(activeSession.publicKey);
  const mintPk = new web3.PublicKey(usdcMint);
  const sellerPk = new web3.PublicKey(sellerWallet);
  const platformPk = new web3.PublicKey(platformWallet || sellerWallet);
  const tokenProgramId = new web3.PublicKey(TOKEN_PROGRAM_ADDR);
  const assocProgramId = new web3.PublicKey(ASSOCIATED_TOKEN_PROGRAM_ADDR);

  const deriveAta = (ownerPk) =>
    web3.PublicKey.findProgramAddressSync(
      [ownerPk.toBuffer(), tokenProgramId.toBuffer(), mintPk.toBuffer()],
      assocProgramId
    )[0];

  const buyerAta = deriveAta(payerPk);
  const sellerAta = deriveAta(sellerPk);
  const platformAta = deriveAta(platformPk);
  const sameRecipient = sellerPk.toBase58() === platformPk.toBase58();

  // Fetch recent blockhash & check destination ATA existence via Worker RPC proxy
  const [bhRes, sellerAtaInfo, platformAtaInfo] = await Promise.all([
    workerSolanaRpc(workerBaseUrl, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    workerSolanaRpc(workerBaseUrl, 'getAccountInfo', [sellerAta.toBase58(), { encoding: 'base64' }]),
    sameRecipient
      ? Promise.resolve({ value: true })
      : workerSolanaRpc(workerBaseUrl, 'getAccountInfo', [platformAta.toBase58(), { encoding: 'base64' }]),
  ]);

  const blockhash = bhRes?.value?.blockhash;
  if (!blockhash) {
    throw new Error('Failed to fetch recent Solana blockhash.');
  }

  const tx = new web3.Transaction();
  tx.feePayer = payerPk;
  tx.recentBlockhash = blockhash;

  // Ensure destination ATAs exist idempotently so fresh seller wallets never fail
  if (!sellerAtaInfo?.value) {
    tx.add(buildCreateAtaIdempotentIx(web3, payerPk, sellerAta, sellerPk, mintPk));
  }
  if (!sameRecipient && !platformAtaInfo?.value) {
    tx.add(buildCreateAtaIdempotentIx(web3, payerPk, platformAta, platformPk, mintPk));
  }

  const totalAtomic = BigInt(Math.round(Number(amountUsdc) * 10 ** USDC_DECIMALS));
  if (sameRecipient) {
    tx.add(
      buildTransferCheckedIx(web3, buyerAta, mintPk, sellerAta, payerPk, totalAtomic, referenceKey)
    );
  } else {
    const sellerAtomic = BigInt(Math.round(Number(sellerUsdc) * 10 ** USDC_DECIMALS));
    const platformAtomic = totalAtomic - sellerAtomic;
    // Instruction 1: 95% direct to Seller USDC ATA (with Solana Pay challenge reference key)
    tx.add(
      buildTransferCheckedIx(web3, buyerAta, mintPk, sellerAta, payerPk, sellerAtomic, referenceKey)
    );
    // Instruction 2: 5% atomic protocol fee to payKA Treasury USDC ATA
    if (platformAtomic > 0n) {
      tx.add(buildTransferCheckedIx(web3, buyerAta, mintPk, platformAta, payerPk, platformAtomic));
    }
  }

  // Sign & Broadcast via Wallet Standard or legacy injected provider
  const chainId = network.includes('devnet') ? 'solana:devnet' : 'solana:mainnet';
  let signature = '';

  if (activeSession.kind === 'standard') {
    const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    const signAndSend = activeSession.provider.features?.['solana:signAndSendTransaction'];
    const signOnly = activeSession.provider.features?.['solana:signTransaction'];

    if (signAndSend?.signAndSendTransaction) {
      const results = await signAndSend.signAndSendTransaction({
        account: activeSession.account,
        transaction: serialized,
        chain: chainId,
      });
      const sigBytes = results?.[0]?.signature;
      signature = typeof sigBytes === 'string' ? sigBytes : bytesToBase58(new Uint8Array(sigBytes));
    } else if (signOnly?.signTransaction) {
      const results = await signOnly.signTransaction({
        account: activeSession.account,
        transaction: serialized,
        chain: chainId,
      });
      const signedBytes = new Uint8Array(results?.[0]?.signedTransaction);
      signature = await workerSolanaRpc(workerBaseUrl, 'sendTransaction', [
        uint8ToBase64(signedBytes),
        { encoding: 'base64', preflightCommitment: 'confirmed' },
      ]);
    } else {
      throw new Error(`${activeSession.name} does not support Solana transaction signing.`);
    }
  } else {
    // Classic injected Phantom / Solflare / Backpack API
    if (typeof activeSession.provider.signTransaction === 'function') {
      const signedTx = await activeSession.provider.signTransaction(tx);
      const rawBytes = signedTx.serialize();
      signature = await workerSolanaRpc(workerBaseUrl, 'sendTransaction', [
        uint8ToBase64(rawBytes),
        { encoding: 'base64', preflightCommitment: 'confirmed' },
      ]);
    } else if (typeof activeSession.provider.signAndSendTransaction === 'function') {
      const sent = await activeSession.provider.signAndSendTransaction(tx);
      signature = typeof sent === 'string' ? sent : sent?.signature || '';
    } else {
      throw new Error(`${activeSession.name} does not expose a Solana signing method.`);
    }
  }

  if (!signature) {
    throw new Error('Wallet returned no Solana transaction signature.');
  }

  // Poll until confirmed onchain so Worker `getTransaction` succeeds immediately
  for (let i = 0; i < 30; i++) {
    const statusRes = await workerSolanaRpc(workerBaseUrl, 'getSignatureStatuses', [
      [signature],
      { searchTransactionHistory: true },
    ]);
    const st = statusRes?.value?.[0];
    if (st?.err) {
      throw new Error(`Solana USDC transfer failed onchain: ${JSON.stringify(st.err)}`);
    }
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') {
      break;
    }
    await new Promise((r) => setTimeout(r, 900));
  }

  return {
    signature,
    shortSignature: `${signature.slice(0, 6)}...${signature.slice(-6)}`,
    network: network.includes('devnet') ? 'solana-devnet' : 'solana-mainnet',
    solscanUrl: network.includes('devnet')
      ? `https://solscan.io/tx/${signature}?cluster=devnet`
      : `https://solscan.io/tx/${signature}`,
    instructionCount: sameRecipient ? 1 : 2,
  };
}
