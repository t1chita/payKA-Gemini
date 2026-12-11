/**
 * payKA — Zero-Dependency Solana Crypto, Base58, Ed25519, ATA PDA & Legacy Wire Tx Compiler
 *
 * Powers:
 *  - P0-2: Real Ed25519 wallet signature verification for Seller Studio plugin updates/pauses
 *  - P0-3: Cryptographic Solana Pay reference public keys bound to HTTP 402 challenges
 *  - P0-4 & P0-7: Real signable Solana SPL USDC 95/5 TransferChecked wire transactions
 *    for Solana Blinks (`POST /api/actions/:slug`) and Mobile / Telegram Solana Pay checkout
 *  - P0-6: Strict 32-byte Base58 Solana public key validation
 */

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map<string, number>();
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP.set(BASE58_ALPHABET[i], i);
}

export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const USDC_DECIMALS = 6;

export function encodeBase58(bytes: Uint8Array): string {
  if (!bytes.length) return '';
  const digits: number[] = [0];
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

export function decodeBase58(input: string): Uint8Array | null {
  const str = (input || '').trim();
  if (!str) return null;
  const bytes: number[] = [0];
  for (let i = 0; i < str.length; i++) {
    const val = BASE58_MAP.get(str[i]);
    if (val === undefined) return null;
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  for (let i = 0; i < str.length && str[i] === '1'; i++) {
    leadingZeros++;
  }
  // Remove trailing zero byte if input was all '1's or had extra 0
  const significant = bytes.length === 1 && bytes[0] === 0 ? [] : bytes.reverse();
  const out = new Uint8Array(leadingZeros + significant.length);
  out.set(significant, leadingZeros);
  return out;
}

export function isValidSolanaPublicKey(address: string): boolean {
  const trimmed = (address || '').trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  const decoded = decodeBase58(trimmed);
  return Boolean(decoded && decoded.length === 32);
}

export function generateRandomReferenceKey(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return encodeBase58(buf);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64(input: string): Uint8Array | null {
  try {
    const bin = atob(input.trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Verifies an Ed25519 detached signature over a UTF-8 message against a Solana Base58 public key.
 * Accepts signatures encoded in either Base58 (64 bytes) or Base64 (64 bytes).
 */
export async function verifySolanaEd25519Signature(params: {
  publicKeyBase58: string;
  message: string;
  signature: string;
}): Promise<boolean> {
  const pubBytes = decodeBase58(params.publicKeyBase58);
  if (!pubBytes || pubBytes.length !== 32) return false;

  let sigBytes = decodeBase58(params.signature);
  if (!sigBytes || sigBytes.length !== 64) {
    sigBytes = decodeBase64(params.signature);
  }
  if (!sigBytes || sigBytes.length !== 64) return false;

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      pubBytes,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const msgBytes = new TextEncoder().encode(params.message);
    return await crypto.subtle.verify('Ed25519', key, sigBytes, msgBytes);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Exact Ed25519 Point-On-Curve Check for Solana PDA / ATA Derivation
// ---------------------------------------------------------------------------

const ED25519_P = (1n << 255n) - 19n;
const ED25519_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n; // -121665/121666 mod p
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n; // 2^((p-1)/4) mod p

function mod(a: bigint, m = ED25519_P): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m = ED25519_P): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

/**
 * RFC 8032 exact compressed Ed25519 point decompression check (matches `ed25519-dalek` / Solana runtime).
 */
export function isOnEd25519Curve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 0; i < 32; i++) {
    const byte = i === 31 ? bytes[i] & 0x7f : bytes[i];
    y |= BigInt(byte) << BigInt(8 * i);
  }
  if (y >= ED25519_P) return false;

  const signBit = (bytes[31] >> 7) & 1;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(ED25519_D * y2 + 1n);

  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  let x = mod(u * v3 * modPow(mod(u * v7), (ED25519_P - 5n) / 8n));

  const vx2 = mod(v * x * x);
  if (vx2 !== u) {
    if (vx2 === mod(-u)) {
      x = mod(x * SQRT_M1);
    } else {
      return false;
    }
  }
  if (x === 0n && signBit === 1) return false;
  return true;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress');

export async function findProgramAddress(
  seeds: Uint8Array[],
  programIdBase58: string
): Promise<{ address: string; bytes: Uint8Array; bump: number }> {
  const programBytes = decodeBase58(programIdBase58);
  if (!programBytes || programBytes.length !== 32) {
    throw new Error(`Invalid programId: ${programIdBase58}`);
  }
  for (let bump = 255; bump >= 0; bump--) {
    const payload = concatBytes(...seeds, new Uint8Array([bump]), programBytes, PDA_MARKER);
    const hashBuf = await crypto.subtle.digest('SHA-256', payload);
    const hashBytes = new Uint8Array(hashBuf);
    if (!isOnEd25519Curve(hashBytes)) {
      return { address: encodeBase58(hashBytes), bytes: hashBytes, bump };
    }
  }
  throw new Error('Unable to find a viable program address nonce.');
}

export async function deriveAssociatedTokenAddress(
  ownerBase58: string,
  mintBase58: string
): Promise<string> {
  const ownerBytes = decodeBase58(ownerBase58);
  const tokenProgBytes = decodeBase58(TOKEN_PROGRAM_ID);
  const mintBytes = decodeBase58(mintBase58);
  if (!ownerBytes || ownerBytes.length !== 32) throw new Error(`Invalid owner pubkey: ${ownerBase58}`);
  if (!tokenProgBytes || !mintBytes || mintBytes.length !== 32) {
    throw new Error(`Invalid mint pubkey: ${mintBase58}`);
  }
  const pda = await findProgramAddress(
    [ownerBytes, tokenProgBytes, mintBytes],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return pda.address;
}

// ---------------------------------------------------------------------------
// Real Solana Legacy Wire Transaction Compiler (SPL USDC 95/5 + Reference Key)
// ---------------------------------------------------------------------------

interface AccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

interface RawInstruction {
  programId: string;
  keys: AccountMeta[];
  data: Uint8Array;
}

function encodeCompactU16(val: number): Uint8Array {
  const out: number[] = [];
  let rem = val;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return new Uint8Array(out);
}

function encodeTransferCheckedData(atomicAmount: bigint, decimals = USDC_DECIMALS): Uint8Array {
  const data = new Uint8Array(10);
  data[0] = 12; // SPL Token TransferChecked opcode
  const view = new DataView(data.buffer);
  view.setBigUint64(1, atomicAmount, true);
  data[9] = decimals;
  return data;
}

function makeCreateAtaIdempotentIx(
  payer: string,
  ata: string,
  owner: string,
  mint: string
): RawInstruction {
  return {
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: new Uint8Array([1]), // CreateIdempotent
  };
}

function makeTransferCheckedIx(
  sourceAta: string,
  mint: string,
  destAta: string,
  owner: string,
  atomicAmount: bigint,
  referenceKey?: string
): RawInstruction {
  const keys: AccountMeta[] = [
    { pubkey: sourceAta, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: destAta, isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: true, isWritable: false },
  ];
  if (referenceKey) {
    keys.push({ pubkey: referenceKey, isSigner: false, isWritable: false });
  }
  return {
    programId: TOKEN_PROGRAM_ID,
    keys,
    data: encodeTransferCheckedData(atomicAmount, USDC_DECIMALS),
  };
}

function compileLegacyTransaction(params: {
  feePayer: string;
  recentBlockhash: string;
  instructions: RawInstruction[];
}): Uint8Array {
  const accountMap = new Map<string, { pubkey: string; isSigner: boolean; isWritable: boolean }>();

  const register = (pubkey: string, isSigner: boolean, isWritable: boolean) => {
    const existing = accountMap.get(pubkey);
    if (!existing) {
      accountMap.set(pubkey, { pubkey, isSigner, isWritable });
    } else {
      existing.isSigner = existing.isSigner || isSigner;
      existing.isWritable = existing.isWritable || isWritable;
    }
  };

  // Fee payer is always writable signer at index 0
  register(params.feePayer, true, true);

  for (const ix of params.instructions) {
    for (const k of ix.keys) {
      register(k.pubkey, k.isSigner, k.isWritable);
    }
    register(ix.programId, false, false);
  }

  // Sort keys strictly per Solana Legacy Message specification:
  // 1. feePayer first, then writable signers, readonly signers, writable non-signers, readonly non-signers
  const rank = (a: { pubkey: string; isSigner: boolean; isWritable: boolean }) => {
    if (a.pubkey === params.feePayer) return 0;
    if (a.isSigner && a.isWritable) return 1;
    if (a.isSigner && !a.isWritable) return 2;
    if (!a.isSigner && a.isWritable) return 3;
    return 4;
  };

  const orderedAccounts = Array.from(accountMap.values()).sort((a, b) => rank(a) - rank(b));

  let numRequiredSignatures = 0;
  let numReadonlySignedAccounts = 0;
  let numReadonlyUnsignedAccounts = 0;

  const keyIndex = new Map<string, number>();
  const keyBytesList: Uint8Array[] = [];

  for (let i = 0; i < orderedAccounts.length; i++) {
    const acc = orderedAccounts[i];
    keyIndex.set(acc.pubkey, i);
    const decoded = decodeBase58(acc.pubkey);
    if (!decoded || decoded.length !== 32) {
      throw new Error(`Invalid Solana account key in tx: ${acc.pubkey}`);
    }
    keyBytesList.push(decoded);
    if (acc.isSigner) {
      numRequiredSignatures++;
      if (!acc.isWritable) numReadonlySignedAccounts++;
    } else if (!acc.isWritable) {
      numReadonlyUnsignedAccounts++;
    }
  }

  const blockhashBytes = decodeBase58(params.recentBlockhash);
  if (!blockhashBytes || blockhashBytes.length !== 32) {
    throw new Error(`Invalid recentBlockhash: ${params.recentBlockhash}`);
  }

  const compiledIxChunks: Uint8Array[] = [];
  for (const ix of params.instructions) {
    const progIdx = keyIndex.get(ix.programId)!;
    const accIndices = new Uint8Array(ix.keys.map((k) => keyIndex.get(k.pubkey)!));
    compiledIxChunks.push(
      concatBytes(
        new Uint8Array([progIdx]),
        encodeCompactU16(accIndices.length),
        accIndices,
        encodeCompactU16(ix.data.length),
        ix.data
      )
    );
  }

  const message = concatBytes(
    new Uint8Array([numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts]),
    encodeCompactU16(orderedAccounts.length),
    ...keyBytesList,
    blockhashBytes,
    encodeCompactU16(params.instructions.length),
    ...compiledIxChunks
  );

  // Unsigned transaction wire format: compact-u16(numRequiredSignatures) + N * 64-byte zero sigs + message
  const emptySigs = new Uint8Array(numRequiredSignatures * 64);
  return concatBytes(encodeCompactU16(numRequiredSignatures), emptySigs, message);
}

/**
 * Compiles a real, signable Solana SPL USDC 95/5 TransferChecked transaction
 * with an attached Solana Pay challenge `referenceKey`.
 */
export async function buildSplitUsdcWireTransaction(params: {
  payer: string;
  usdcMint: string;
  sellerWallet: string;
  platformWallet: string;
  amountUsdc: number;
  recentBlockhash: string;
  referenceKey: string;
  createSellerAta?: boolean;
  createPlatformAta?: boolean;
}): Promise<{
  transactionBase64: string;
  buyerAta: string;
  sellerAta: string;
  platformAta: string;
  totalAtomic: bigint;
  sellerAtomic: bigint;
  platformAtomic: bigint;
}> {
  const [buyerAta, sellerAta, platformAta] = await Promise.all([
    deriveAssociatedTokenAddress(params.payer, params.usdcMint),
    deriveAssociatedTokenAddress(params.sellerWallet, params.usdcMint),
    deriveAssociatedTokenAddress(params.platformWallet, params.usdcMint),
  ]);

  const sameRecipient = params.sellerWallet === params.platformWallet;
  const totalAtomic = BigInt(Math.round(params.amountUsdc * 10 ** USDC_DECIMALS));
  const sellerAtomic = sameRecipient
    ? totalAtomic
    : BigInt(Math.round(params.amountUsdc * 0.95 * 10 ** USDC_DECIMALS));
  const platformAtomic = sameRecipient ? 0n : totalAtomic - sellerAtomic;

  const instructions: RawInstruction[] = [];

  if (params.createSellerAta) {
    instructions.push(
      makeCreateAtaIdempotentIx(params.payer, sellerAta, params.sellerWallet, params.usdcMint)
    );
  }
  if (!sameRecipient && params.createPlatformAta) {
    instructions.push(
      makeCreateAtaIdempotentIx(params.payer, platformAta, params.platformWallet, params.usdcMint)
    );
  }

  if (sameRecipient) {
    instructions.push(
      makeTransferCheckedIx(
        buyerAta,
        params.usdcMint,
        sellerAta,
        params.payer,
        totalAtomic,
        params.referenceKey
      )
    );
  } else {
    // Instruction 1: 95% direct to creator wallet (with Solana Pay challenge reference key)
    instructions.push(
      makeTransferCheckedIx(
        buyerAta,
        params.usdcMint,
        sellerAta,
        params.payer,
        sellerAtomic,
        params.referenceKey
      )
    );
    // Instruction 2: 5% protocol fee to payKA treasury
    if (platformAtomic > 0n) {
      instructions.push(
        makeTransferCheckedIx(
          buyerAta,
          params.usdcMint,
          platformAta,
          params.payer,
          platformAtomic
        )
      );
    }
  }

  const txBytes = compileLegacyTransaction({
    feePayer: params.payer,
    recentBlockhash: params.recentBlockhash,
    instructions,
  });

  return {
    transactionBase64: bytesToBase64(txBytes),
    buyerAta,
    sellerAta,
    platformAta,
    totalAtomic,
    sellerAtomic,
    platformAtomic,
  };
}
