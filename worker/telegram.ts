/**
 * payKA — Telegram Bot Engine (Cloudflare Worker Native)
 *
 * Design & Product Guarantees:
 *  - STRICT ZERO-EMOJI POLICY: No Unicode emojis appear in any message, caption,
 *    inline button label, command description, or error response.
 *  - LOGICAL, NON-SPAMMY VISUAL DELIVERY: Uses 14 payKA sketchbook cards served
 *    from `/assets/tg/*.png`. Attaches at most 1 contextual card at key milestones
 *    (/start, /tools, HTTP 402 gate, unlocked verdict/tool report, guardrail hold,
 *    /sell) with per-chat deduplication cooldown, and edits messages in-place on
 *    intermediate button clicks.
 *  - ZERO MOCK DATA: All reports execute live CoinGecko Analyst API v3 calls,
 *    persist per-chat spend caps & verified receipts in Cloudflare KV (`PAYKA_TOOLS`),
 *    and enforce fail-closed Solana x402 payment verification (`worker/solana402.ts`).
 *
 * Routes wired in `worker/index.ts`:
 *  - POST /api/v1/telegram/webhook  -> Telegram Bot API webhook receiver
 *  - GET  /api/v1/telegram/status   -> Safe status check (never exposes bot token)
 *  - POST /api/v1/telegram/setup    -> Registers Telegram webhook + bot command menu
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
  BUILTIN_PLUGINS,
  PaykaPluginRecord,
  listCustomPlugins,
  getPluginBySlug,
  runCustomPluginReport,
} from './plugins';
import {
  WorkerEnv,
  DEFAULT_SELLER_WALLET,
  jsonResponse,
  shortAddress,
  verifyPaymentSignature,
  isDemoSignatureAllowed,
  getExpectedUsdcMint,
  isDevnetRpc,
  createAndStoreChallenge,
  findTransactionSignatureByReference,
} from './solana402';

// ---------------------------------------------------------------------------
// 1. Branded Visual Catalog (14 Design-System-Aligned Cards in /assets/tg/)
// ---------------------------------------------------------------------------

export type TelegramVisualKey =
  | 'welcome'
  | 'catalog'
  | 'gate402'
  | 'verdict_low'
  | 'verdict_mod'
  | 'verdict_high'
  | 'whale_flow'
  | 'new_pools'
  | 'swap_safe'
  | 'swap_blocked'
  | 'why_moved'
  | 'dao_treasury'
  | 'guardrail'
  | 'seller';

export const TELEGRAM_VISUAL_FILES: Record<TelegramVisualKey, string> = {
  welcome: '01_welcome_vending.png',
  catalog: '02_tools_catalog.png',
  gate402: '03_http402_gate.png',
  verdict_low: '04_verdict_low_risk.png',
  verdict_mod: '05_verdict_moderate_risk.png',
  verdict_high: '06_verdict_high_risk.png',
  whale_flow: '07_tool_whale_flow.png',
  new_pools: '08_tool_new_pools.png',
  swap_safe: '09_tool_swap_safe.png',
  swap_blocked: '10_tool_swap_blocked.png',
  why_moved: '11_tool_why_moved.png',
  dao_treasury: '12_tool_dao_treasury.png',
  guardrail: '13_guardrail_blocked.png',
  seller: '14_seller_studio_blink.png',
};

// Prevent resending the exact same visual back-to-back within 60 seconds
const IMAGE_DEDUP_COOLDOWN_MS = 60_000;

export const KNOWN_SOLANA_TICKERS: Record<string, { symbol: string; mint: string }> = {
  BONK: { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
  JUP: { symbol: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
  WIF: { symbol: 'WIF', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
  POPCAT: { symbol: 'POPCAT', mint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr' },
  SOL: { symbol: 'WSOL', mint: 'So11111111111111111111111111111111111111112' },
};

// ---------------------------------------------------------------------------
// 2. Telegram API & State Types
// ---------------------------------------------------------------------------

export interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineButton[][];
}

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id: number;
    chat: { id: number; type?: string; title?: string; username?: string };
    from?: { id: number; username?: string; first_name?: string };
    text?: string;
    caption?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number; username?: string; first_name?: string };
    message?: {
      message_id: number;
      chat: { id: number; type?: string };
      photo?: unknown[];
    };
    data?: string;
  };
}

export interface TelegramApiAction {
  method: 'sendMessage' | 'sendPhoto' | 'editMessageText' | 'editMessageCaption' | 'answerCallbackQuery';
  payload: Record<string, unknown>;
  visualKey?: TelegramVisualKey;
}

export type TelegramTransport = (action: TelegramApiAction) => Promise<void>;

export interface PendingToolCheck {
  slug: string;
  toolId: string;
  toolName: string;
  mint: string;
  symbolHint?: string;
  priceUsdc: number;
  sellerWallet: string;
  challengeId?: string;
  reference?: string;
  quotePrice?: number | null;
  approvedOnce: boolean;
  createdAt: string;
}

export interface TelegramReceiptRecord {
  toolName: string;
  slug: string;
  symbol: string;
  mint: string;
  priceUsdc: number;
  safetyScore: number;
  riskLabel: string;
  signature: string;
  solscanUrl: string;
  timestamp: string;
}

export interface TelegramUserState {
  chatId: number;
  perCallCap: number;
  dailyLimit: number;
  dailySpent: number;
  dailyDate: string;
  pendingCheck: PendingToolCheck | null;
  lastTokenMint?: string;
  lastImageKey?: TelegramVisualKey;
  lastImageAt?: number;
  receipts: TelegramReceiptRecord[];
}

const TG_USER_KV_PREFIX = 'tg_user:';
const memoryTgUsers = new Map<number, TelegramUserState>();

// ---------------------------------------------------------------------------
// 3. KV Persistence Helpers (Zero Dummy Data)
// ---------------------------------------------------------------------------

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultUserState(chatId: number): TelegramUserState {
  return {
    chatId,
    perCallCap: 0.25,
    dailyLimit: 2.0,
    dailySpent: 0,
    dailyDate: todayUtc(),
    pendingCheck: null,
    receipts: [],
  };
}

export async function loadTelegramUserState(
  chatId: number,
  env: WorkerEnv
): Promise<TelegramUserState> {
  let state: TelegramUserState | null = null;
  if (env.PAYKA_TOOLS) {
    try {
      state = await env.PAYKA_TOOLS.get<TelegramUserState>(`${TG_USER_KV_PREFIX}${chatId}`, 'json');
    } catch {
      state = null;
    }
  }
  if (!state) {
    state = memoryTgUsers.get(chatId) || defaultUserState(chatId);
  }
  const today = todayUtc();
  if (state.dailyDate !== today) {
    state.dailyDate = today;
    state.dailySpent = 0;
  }
  if (!Array.isArray(state.receipts)) {
    state.receipts = [];
  }
  return state;
}

export async function saveTelegramUserState(
  state: TelegramUserState,
  env: WorkerEnv
): Promise<void> {
  memoryTgUsers.set(state.chatId, state);
  if (env.PAYKA_TOOLS) {
    try {
      await env.PAYKA_TOOLS.put(`${TG_USER_KV_PREFIX}${state.chatId}`, JSON.stringify(state));
    } catch {
      // Keep isolate state updated if KV transiently fails
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Formatting, HTML Escaping & Visual Selection Helpers
// ---------------------------------------------------------------------------

function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 3)}...`;
}

function getBaseUrl(env: WorkerEnv, origin: string): string {
  return (env.PUBLIC_BASE_URL || origin || 'https://payka-api.payka-t1chita.workers.dev').replace(/\/+$/, '');
}

function buildVisualUrl(visualKey: TelegramVisualKey, baseUrl: string): string {
  return `${baseUrl}/assets/tg/${TELEGRAM_VISUAL_FILES[visualKey]}`;
}

function buildAppButton(
  text: string,
  targetUrl: string,
  isPrivateChat: boolean
): TelegramInlineButton {
  return isPrivateChat ? { text, web_app: { url: targetUrl } } : { text, url: targetUrl };
}

function shouldSendVisual(
  state: TelegramUserState,
  visualKey: TelegramVisualKey,
  force = false
): boolean {
  if (force) return true;
  if (!state.lastImageKey || !state.lastImageAt) return true;
  if (state.lastImageKey === visualKey && Date.now() - state.lastImageAt < IMAGE_DEDUP_COOLDOWN_MS) {
    return false;
  }
  return true;
}

export function selectReportVisual(
  plugin: PaykaPluginRecord,
  report: GroundedReportResponse
): TelegramVisualKey {
  if (plugin.id === 'whale-flow-snapshot') return 'whale_flow';
  if (plugin.id === 'new-pool-scout') return 'new_pools';
  if (plugin.id === 'spike-explainer') return 'why_moved';
  if (plugin.id === 'dao-treasury-audit') return 'dao_treasury';
  if (plugin.id === 'swap-price-guard') {
    return report.swap_guard?.status === 'BLOCKED' ? 'swap_blocked' : 'swap_safe';
  }
  if (report.risk_tone === 'coral') return 'verdict_high';
  if (report.risk_tone === 'gold') return 'verdict_mod';
  return 'verdict_low';
}

async function sendVisualOrText(params: {
  chatId: number;
  state: TelegramUserState;
  visualKey: TelegramVisualKey;
  textHtml: string;
  replyMarkup?: TelegramInlineKeyboardMarkup;
  baseUrl: string;
  transport: TelegramTransport;
  forceVisual?: boolean;
}): Promise<void> {
  const usePhoto = shouldSendVisual(params.state, params.visualKey, params.forceVisual);
  if (usePhoto) {
    const caption = truncateText(params.textHtml, 1000);
    params.state.lastImageKey = params.visualKey;
    params.state.lastImageAt = Date.now();
    await params.transport({
      method: 'sendPhoto',
      visualKey: params.visualKey,
      payload: {
        chat_id: params.chatId,
        photo: buildVisualUrl(params.visualKey, params.baseUrl),
        caption,
        parse_mode: 'HTML',
        ...(params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
      },
    });
    return;
  }

  await params.transport({
    method: 'sendMessage',
    payload: {
      chat_id: params.chatId,
      text: truncateText(params.textHtml, 4000),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// 5. Natural-Language Mint / Ticker / Intent Parser
// ---------------------------------------------------------------------------

function extractTokenReference(text: string): { mint: string; symbolHint?: string } | null {
  const trimmed = text.trim();
  // Match raw 32-44 char Base58 Solana mint (skipping 64-96 char tx signatures)
  const tokens = trimmed.split(/[\s,;:()[\]{}"'<>]+/).filter(Boolean);
  for (const word of tokens) {
    if (word.length >= 32 && word.length <= 44 && isValidSolanaMint(word)) {
      const known = Object.values(KNOWN_SOLANA_TICKERS).find((t) => t.mint === word);
      return { mint: word, symbolHint: known?.symbol };
    }
  }
  // Match known tickers ($BONK, BONK, JUP, WIF, POPCAT)
  for (const word of tokens) {
    const clean = word.replace(/^\$/, '').toUpperCase();
    if (KNOWN_SOLANA_TICKERS[clean]) {
      return KNOWN_SOLANA_TICKERS[clean];
    }
  }
  return null;
}

function extractSolanaSignature(text: string): string | null {
  const tokens = text.trim().split(/\s+/);
  for (const token of tokens) {
    if (token.startsWith('demo_tx_') && token.length >= 10) return token;
    if (/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(token)) return token;
  }
  return null;
}

function detectIntendedToolSlug(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes('whale') || lower.includes('dump') || lower.includes('pnl')) {
    return 'wallet-pnl-whale-flow';
  }
  if (lower.includes('new pool') || lower.includes('new_pool') || lower.includes('scout') || lower.includes('launch')) {
    return 'solana-new-pool-scout';
  }
  if (lower.includes('swap') || lower.includes('slippage') || lower.includes('quote')) {
    return 'pre-trade-swap-guard';
  }
  if (lower.includes('why') || lower.includes('move') || lower.includes('spike') || lower.includes('pump')) {
    return 'why-did-it-move';
  }
  if (lower.includes('dao') || lower.includes('treasury') || lower.includes('runway')) {
    return 'squads-dao-treasury-audit';
  }
  if (lower.includes('rug') || lower.includes('safe') || lower.includes('audit') || lower.includes('scam')) {
    return 'sol-rug-check';
  }
  return null;
}

function extractQuotePrice(text: string): number | null {
  const m = text.match(/(?:quote|price|at)\s*[:=]?\s*\$?([0-9]*\.?[0-9]+)/i);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

// ---------------------------------------------------------------------------
// 6. Live CoinGecko Execution & Report Formatter
// ---------------------------------------------------------------------------

async function executePluginReport(
  plugin: PaykaPluginRecord,
  mint: string,
  quotePrice: number | null,
  env: WorkerEnv
): Promise<GroundedReportResponse> {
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

function formatUnlockedReportHtml(params: {
  plugin: PaykaPluginRecord;
  report: GroundedReportResponse;
  signatureShort: string;
  sellerUsdc: number;
  platformUsdc: number;
}): string {
  const { plugin, report, signatureShort, sellerUsdc, platformUsdc } = params;
  const t = report.token;

  const lines: string[] = [
    `<b>payKA  |  HTTP 200 OK</b>`,
    `<b>${esc(plugin.title)}</b>`,
    `Token: <b>${esc(t.name)} (${esc(t.symbol)})</b>  <code>${esc(shortAddress(t.mint))}</code>`,
  ];

  if (report.swap_guard) {
    lines.push(
      `Swap Verdict: <b>${esc(report.swap_guard.status)}</b>  |  Divergence: <code>${report.swap_guard.divergence_pct.toFixed(2)}%</code>`
    );
  } else {
    lines.push(
      `Safety Score: <b>${report.safety_score} / 100 (${esc(report.risk_label)})</b>`
    );
  }

  lines.push('');

  for (const metric of report.metrics.slice(0, 4)) {
    lines.push(
      `- <b>${esc(metric.label)}:</b> <code>${esc(metric.value)}</code> (${esc(truncateText(metric.delta, 48))})`
    );
  }

  if (report.executive_memo && report.executive_memo.length > 0) {
    lines.push('');
    lines.push(`<b>Summary:</b> ${esc(truncateText(report.executive_memo[0], 170))}`);
  }

  const firstSource = report.citations?.[0]?.source_endpoint || 'CoinGecko Analyst API v3';
  const compactSource = firstSource.replace(/^https?:\/\//, '');

  lines.push('');
  lines.push(`Provider: <code>${esc(report.provider)}</code>`);
  lines.push(`Source: <code>${esc(truncateText(compactSource, 62))}</code>`);
  lines.push(
    `Settlement: <code>$${plugin.priceUsdc.toFixed(2)} USDC</code> (95% Seller $${sellerUsdc.toFixed(4)} / 5% payKA $${platformUsdc.toFixed(4)})  |  Tx: <code>${esc(signatureShort)}</code>`
  );

  return truncateText(lines.join('\n'), 995);
}

// ---------------------------------------------------------------------------
// 7. Interactive Handlers (Commands, Callbacks, Guardrails, Payment)
// ---------------------------------------------------------------------------

async function sendWelcome(
  chatId: number,
  isPrivate: boolean,
  state: TelegramUserState,
  baseUrl: string,
  transport: TelegramTransport
): Promise<void> {
  const remaining = Math.max(0, state.dailyLimit - state.dailySpent);
  const textHtml = [
    `<b>payKA  |  Solana x402 Vending Machine</b>`,
    ``,
    `Pay <code>$0.05 - $0.50 USDC</code> per verified CoinGecko onchain check. Zero monthly subscriptions, zero custody.`,
    ``,
    `<b>Quick Start:</b>`,
    `- Paste any Solana token mint or ticker (<code>BONK</code>, <code>JUP</code>, <code>WIF</code>, <code>POPCAT</code>)`,
    `- Pick a live tool and settle via payKA Mini App or Solana tx signature`,
    `- Inspect live CoinGecko Pro data and raw upstream citations`,
    ``,
    `Active Guardrail: <code>$${state.perCallCap.toFixed(2)}/call</code>  |  <code>$${remaining.toFixed(2)}</code> left today`,
  ].join('\n');

  const keyboard: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [buildAppButton('Open payKA Mini App', `${baseUrl}/?tg=1`, isPrivate)],
      [
        { text: 'Browse Live Tools', callback_data: 'tools' },
        { text: 'Spend Cap Settings', callback_data: 'cap' },
      ],
      [
        { text: 'Check BONK', callback_data: `tk:${KNOWN_SOLANA_TICKERS.BONK.mint}` },
        { text: 'Check JUP', callback_data: `tk:${KNOWN_SOLANA_TICKERS.JUP.mint}` },
        { text: 'Become a Seller', callback_data: 'sell' },
      ],
    ],
  };

  await sendVisualOrText({
    chatId,
    state,
    visualKey: 'welcome',
    textHtml,
    replyMarkup: keyboard,
    baseUrl,
    transport,
  });
}

async function sendToolsCatalog(
  chatId: number,
  isPrivate: boolean,
  state: TelegramUserState,
  env: WorkerEnv,
  baseUrl: string,
  transport: TelegramTransport
): Promise<void> {
  const custom = (await listCustomPlugins(env)).filter((p) => !p.paused);
  const lines: string[] = [
    `<b>payKA Live Tool Marketplace</b>`,
    `All tools query live CoinGecko Analyst API v3 endpoints behind HTTP 402.`,
    ``,
    `<b>Built-In Tools (6):</b>`,
  ];

  for (const p of BUILTIN_PLUGINS) {
    lines.push(`- <b>${esc(p.title)}</b> — <code>$${p.priceUsdc.toFixed(2)} USDC</code>`);
  }

  if (custom.length > 0) {
    lines.push(``);
    lines.push(`<b>Community Seller Studio KV Plugins (${custom.length}):</b>`);
    for (const c of custom.slice(0, 4)) {
      lines.push(`- <b>${esc(c.title)}</b> — <code>$${c.priceUsdc.toFixed(2)} USDC</code>`);
    }
  }

  lines.push(``);
  lines.push(`Paste any Solana mint or tap a quick ticker below to run a check.`);

  const keyboard: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [
        { text: 'Check BONK', callback_data: `tk:${KNOWN_SOLANA_TICKERS.BONK.mint}` },
        { text: 'Check JUP', callback_data: `tk:${KNOWN_SOLANA_TICKERS.JUP.mint}` },
        { text: 'Check WIF', callback_data: `tk:${KNOWN_SOLANA_TICKERS.WIF.mint}` },
      ],
      [buildAppButton('Open Full Marketplace', `${baseUrl}/?tg=1&view=explore`, isPrivate)],
    ],
  };

  await sendVisualOrText({
    chatId,
    state,
    visualKey: 'catalog',
    textHtml: lines.join('\n'),
    replyMarkup: keyboard,
    baseUrl,
    transport,
  });
}

async function sendTokenToolPicker(
  chatId: number,
  mint: string,
  symbolHint: string | undefined,
  state: TelegramUserState,
  env: WorkerEnv,
  transport: TelegramTransport
): Promise<void> {
  state.lastTokenMint = mint;
  const custom = (await listCustomPlugins(env)).filter((p) => !p.paused).slice(0, 2);
  const remaining = Math.max(0, state.dailyLimit - state.dailySpent);
  const tokenLabel = symbolHint ? `${esc(symbolHint)} (<code>${esc(shortAddress(mint))}</code>)` : `<code>${esc(shortAddress(mint))}</code>`;

  const textHtml = [
    `<b>Target Token Detected</b>`,
    `Token: ${tokenLabel}`,
    `Guardrail: <code>$${state.perCallCap.toFixed(2)}/call</code>  |  <code>$${remaining.toFixed(2)}</code> remaining today`,
    ``,
    `Select a live CoinGecko check below:`,
  ].join('\n');

  const rows: TelegramInlineButton[][] = [
    [
      { text: 'Rug Check ($0.25)', callback_data: `run:sol-rug-check` },
      { text: 'Why Moved ($0.10)', callback_data: `run:why-did-it-move` },
    ],
    [
      { text: 'Swap Guard ($0.05)', callback_data: `run:pre-trade-swap-guard` },
      { text: 'New-Pool Scout ($0.15)', callback_data: `run:solana-new-pool-scout` },
    ],
    [
      { text: 'Whale Flow ($0.20)', callback_data: `run:wallet-pnl-whale-flow` },
      { text: 'DAO Audit ($0.50)', callback_data: `run:squads-dao-treasury-audit` },
    ],
  ];

  if (custom.length > 0) {
    rows.push(
      custom.map((c) => ({
        text: `${truncateText(c.title, 18)} ($${c.priceUsdc.toFixed(2)})`,
        callback_data: `run:${c.slug.slice(0, 48)}`,
      }))
    );
  }

  // Plain text message here (no image spam during tool selection)
  await transport({
    method: 'sendMessage',
    payload: {
      chat_id: chatId,
      text: textHtml,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows },
    },
  });
}

async function computeTelegramDeliverToken(
  chatId: number,
  challengeId: string,
  env: WorkerEnv
): Promise<string> {
  const secret = (env.TELEGRAM_WEBHOOK_SECRET || env.TELEGRAM_BOT_TOKEN || 'payka-local-dev-tkt').trim();
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${chatId}:${challengeId}`)
  );
  return Array.from(new Uint8Array(sigBuf))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function initiateToolCheckout(params: {
  chatId: number;
  isPrivate: boolean;
  plugin: PaykaPluginRecord;
  mint: string;
  symbolHint?: string;
  quotePrice?: number | null;
  approvedOnce?: boolean;
  state: TelegramUserState;
  env: WorkerEnv;
  baseUrl: string;
  transport: TelegramTransport;
}): Promise<void> {
  const { chatId, isPrivate, plugin, mint, symbolHint, quotePrice, approvedOnce, state, env, baseUrl, transport } = params;
  const remainingDaily = Number(Math.max(0, state.dailyLimit - state.dailySpent).toFixed(4));
  const exceedsPerCall = plugin.priceUsdc > state.perCallCap + 1e-6;
  const exceedsDaily = plugin.priceUsdc > remainingDaily + 1e-6;

  const sellerWallet = (plugin.payoutWallet || env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();
  const treasuryWallet = (env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET).trim();

  state.pendingCheck = {
    slug: plugin.slug,
    toolId: plugin.id,
    toolName: plugin.title,
    mint,
    symbolHint,
    priceUsdc: plugin.priceUsdc,
    sellerWallet,
    quotePrice: quotePrice ?? null,
    approvedOnce: Boolean(approvedOnce),
    createdAt: new Date().toISOString(),
  };

  // Spend-Cap Guardrail Check
  if ((exceedsPerCall || exceedsDaily) && !approvedOnce) {
    const reason = exceedsPerCall
      ? `Tool price ($${plugin.priceUsdc.toFixed(2)} USDC) exceeds your per-call cap ($${state.perCallCap.toFixed(2)} USDC).`
      : `Tool price ($${plugin.priceUsdc.toFixed(2)} USDC) exceeds your remaining daily budget ($${remainingDaily.toFixed(2)} USDC).`;

    const textHtml = [
      `<b>Spend-Cap Guardrail Triggered</b>`,
      ``,
      `Tool: <b>${esc(plugin.title)}</b>`,
      `Target: <code>${esc(shortAddress(mint))}</code>`,
      `Reason: ${esc(reason)}`,
      ``,
      `Execution paused before any USDC moves. Approve this call once, raise your cap, or cancel.`,
    ].join('\n');

    const keyboard: TelegramInlineKeyboardMarkup = {
      inline_keyboard: [
        [{ text: `Approve Once ($${plugin.priceUsdc.toFixed(2)} USDC)`, callback_data: 'approve_once' }],
        [
          { text: 'Raise Spend Cap', callback_data: 'cap' },
          { text: 'Cancel', callback_data: 'cancel' },
        ],
      ],
    };

    await sendVisualOrText({
      chatId,
      state,
      visualKey: 'guardrail',
      textHtml,
      replyMarkup: keyboard,
      baseUrl,
      transport,
    });
    return;
  }

  // Issue server-stored HTTP 402 Payment Challenge with unique Solana Pay reference key (P0-3 & P0-7)
  const storedChallenge = await createAndStoreChallenge({
    amountUsdc: plugin.priceUsdc,
    recipient: sellerWallet,
    resource: `/api/v1/run/${plugin.slug}?mint=${mint}`,
    env,
  });

  if (state.pendingCheck) {
    state.pendingCheck.challengeId = storedChallenge.challenge_id;
    state.pendingCheck.reference = storedChallenge.reference;
  }

  const sellerUsdc = Number((plugin.priceUsdc * 0.95).toFixed(4));
  const platformUsdc = Number((plugin.priceUsdc - sellerUsdc).toFixed(4));
  const networkLabel = isDevnetRpc(env) ? 'solana-devnet' : 'solana-mainnet';
  const usdcMint = getExpectedUsdcMint(env);
  const demoAllowed = isDemoSignatureAllowed(env);
  const deliverToken = await computeTelegramDeliverToken(chatId, storedChallenge.challenge_id, env);

  const actionUrl = `solana-action:${baseUrl}/api/actions/${encodeURIComponent(plugin.slug)}?mint=${encodeURIComponent(mint)}&challengeId=${encodeURIComponent(storedChallenge.challenge_id)}`;
  const dialToPayUrl = `https://dial.to/?action=${encodeURIComponent(actionUrl)}`;
  const miniAppUrl = `${baseUrl}/?tg=1&tool=${encodeURIComponent(plugin.slug)}&mint=${encodeURIComponent(mint)}&challengeId=${encodeURIComponent(storedChallenge.challenge_id)}&chat=${chatId}&tkt=${deliverToken}`;

  const textHtml = [
    `<b>HTTP 402 Payment Required</b>`,
    ``,
    `Tool: <b>${esc(plugin.title)}</b>`,
    `Target: ${symbolHint ? `<b>${esc(symbolHint)}</b> ` : ''}<code>${esc(shortAddress(mint))}</code>`,
    `Amount: <code>$${plugin.priceUsdc.toFixed(2)} USDC</code> (${networkLabel})`,
    `Split: 95% Seller (<code>$${sellerUsdc.toFixed(4)}</code>) / 5% payKA (<code>$${platformUsdc.toFixed(4)}</code>)`,
    `Challenge: <code>${esc(storedChallenge.challenge_id)}</code>`,
    `Seller: <code>${esc(shortAddress(sellerWallet))}</code> | USDC: <code>${esc(shortAddress(usdcMint))}</code>`,
    ``,
    `<b>Mobile &amp; Desktop Unlock:</b>`,
    `1. Tap <b>Pay via Solana Pay Wallet</b> (or <b>Mini App</b>) to sign the atomic 95/5 transfer.`,
    `2. Tap <b>Check Payment Status</b> below — payKA detects your payment automatically via its reference key.`,
  ].join('\n');

  const rows: TelegramInlineButton[][] = [
    [{ text: `Pay $${plugin.priceUsdc.toFixed(2)} via Solana Pay Wallet`, url: dialToPayUrl }],
    [buildAppButton(`Open payKA Mini App Checkout`, miniAppUrl, isPrivate)],
    [{ text: 'Check Payment Status', callback_data: 'check_pay' }],
  ];
  if (demoAllowed) {
    rows.push([{ text: 'Unlock via Local Dev Sandbox', callback_data: 'dev_unlock' }]);
  }
  rows.push([{ text: 'Cancel', callback_data: 'cancel' }]);

  await sendVisualOrText({
    chatId,
    state,
    visualKey: 'gate402',
    textHtml,
    replyMarkup: { inline_keyboard: rows },
    baseUrl,
    transport,
  });
}

async function handlePaymentAndUnlock(params: {
  chatId: number;
  isPrivate: boolean;
  signature: string;
  state: TelegramUserState;
  env: WorkerEnv;
  baseUrl: string;
  transport: TelegramTransport;
}): Promise<void> {
  const { chatId, isPrivate, signature, state, env, baseUrl, transport } = params;
  const pending = state.pendingCheck;

  if (!pending) {
    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: `<b>No Pending Check</b>\nPaste a Solana token mint or ticker (for example, <code>BONK</code>) and pick a tool before submitting a payment signature.`,
        parse_mode: 'HTML',
      },
    });
    return;
  }

  const plugin = await getPluginBySlug(pending.slug, env);
  if (!plugin || plugin.paused) {
    state.pendingCheck = null;
    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: `<b>Tool Unavailable</b>\nThe requested tool is no longer active. Run /tools to browse live tools.`,
        parse_mode: 'HTML',
      },
    });
    return;
  }

  // Strict Fail-Closed x402 Solana Verification (challenge reference + atomic integer 95/5 split)
  const verification = await verifyPaymentSignature({
    signature,
    challengeId: pending.challengeId,
    amountUsdc: pending.priceUsdc,
    recipient: pending.sellerWallet,
    resource: `/api/v1/run/${plugin.slug}?mint=${pending.mint}`,
    env,
  });

  if (!verification.ok) {
    let reason = 'Payment signature could not be verified onchain.';
    try {
      const errBody = (await verification.response.clone().json()) as { message?: string };
      if (errBody?.message) reason = errBody.message;
    } catch {}

    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: [
          `<b>HTTP 402 Verification Failed</b>`,
          ``,
          `${esc(reason)}`,
          ``,
          `Pending check remains open for <b>${esc(plugin.title)}</b> (<code>$${pending.priceUsdc.toFixed(2)} USDC</code>). Complete checkout via Solana Pay or tap Check Payment Status.`,
        ].join('\n'),
        parse_mode: 'HTML',
      },
    });
    return;
  }

  // Fetch 100% live CoinGecko Pro data BEFORE burning the signature (P0-5)
  let report: GroundedReportResponse;
  try {
    report = await executePluginReport(plugin, pending.mint, pending.quotePrice ?? null, env);
  } catch (err) {
    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: `<b>CoinGecko Upstream Error</b>\nPayment (<code>${esc(verification.receipt.short_signature)}</code>) was NOT burned because CoinGecko returned an error: ${esc(err instanceof Error ? err.message : String(err))}\nTap Check Payment Status to retry safely.`,
        parse_mode: 'HTML',
      },
    });
    return;
  }

  // P0-5: Commit signature redemption ONLY AFTER live CoinGecko report succeeded!
  await verification.commitRedemption();

  // Update persisted user spend & receipts
  state.dailySpent = Number((state.dailySpent + pending.priceUsdc).toFixed(4));
  state.pendingCheck = null;
  state.receipts.unshift({
    toolName: plugin.title,
    slug: plugin.slug,
    symbol: report.token.symbol,
    mint: report.token.mint,
    priceUsdc: pending.priceUsdc,
    safetyScore: report.safety_score,
    riskLabel: report.risk_label,
    signature: verification.receipt.signature,
    solscanUrl: verification.receipt.solscan_url,
    timestamp: new Date().toISOString(),
  });
  if (state.receipts.length > 20) {
    state.receipts = state.receipts.slice(0, 20);
  }

  const visualKey = selectReportVisual(plugin, report);
  const reportHtml = formatUnlockedReportHtml({
    plugin,
    report,
    signatureShort: verification.receipt.short_signature,
    sellerUsdc: verification.receipt.seller_payout_usdc,
    platformUsdc: verification.receipt.payka_fee_usdc,
  });

  const fullReportUrl = `${baseUrl}/?tg=1&tool=${encodeURIComponent(plugin.slug)}&mint=${encodeURIComponent(pending.mint)}`;
  const keyboard: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [
        buildAppButton('Full Report & Raw JSON', fullReportUrl, isPrivate),
        { text: 'View Tx on Solscan', url: verification.receipt.solscan_url },
      ],
      [{ text: 'Run Another Tool', callback_data: `tk:${pending.mint}` }],
    ],
  };

  // Always show the exact verdict/tool visual for an unlocked report
  await sendVisualOrText({
    chatId,
    state,
    visualKey,
    textHtml: reportHtml,
    replyMarkup: keyboard,
    baseUrl,
    transport,
    forceVisual: true,
  });
}

function buildCapSettingsView(state: TelegramUserState): {
  textHtml: string;
  replyMarkup: TelegramInlineKeyboardMarkup;
} {
  const remaining = Math.max(0, state.dailyLimit - state.dailySpent);
  const textHtml = [
    `<b>Spend-Cap Guardrail Settings</b>`,
    ``,
    `Per-Call Auto-Approve Cap: <code>$${state.perCallCap.toFixed(2)} USDC</code>`,
    `Daily Budget Limit: <code>$${state.dailyLimit.toFixed(2)} USDC</code>`,
    `Spent Today (UTC ${state.dailyDate}): <code>$${state.dailySpent.toFixed(2)} USDC</code>`,
    `Remaining Today: <code>$${remaining.toFixed(2)} USDC</code>`,
    ``,
    `Tap a preset below or send <code>/cap 0.50 5.00</code> to set custom per-call and daily limits.`,
  ].join('\n');

  const replyMarkup: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [
        { text: '$0.10 / call', callback_data: 'setcap:0.10' },
        { text: '$0.25 / call', callback_data: 'setcap:0.25' },
        { text: '$0.50 / call', callback_data: 'setcap:0.50' },
        { text: '$1.00 / call', callback_data: 'setcap:1.00' },
      ],
      [
        { text: 'Daily $2.00', callback_data: 'setdaily:2.00' },
        { text: 'Daily $5.00', callback_data: 'setdaily:5.00' },
        { text: 'Daily $10.00', callback_data: 'setdaily:10.00' },
      ],
    ],
  };

  return { textHtml, replyMarkup };
}

async function sendReceipts(
  chatId: number,
  state: TelegramUserState,
  transport: TelegramTransport
): Promise<void> {
  if (!state.receipts.length) {
    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: [
          `<b>Unlock Receipts</b>`,
          ``,
          `No verified onchain unlocks recorded for this chat yet.`,
          `Paste a Solana token mint or send <code>/tools</code> to run your first live CoinGecko check.`,
        ].join('\n'),
        parse_mode: 'HTML',
      },
    });
    return;
  }

  const lines: string[] = [
    `<b>Verified Unlock Receipts (Latest ${Math.min(5, state.receipts.length)})</b>`,
    ``,
  ];

  for (const r of state.receipts.slice(0, 5)) {
    lines.push(
      `- <b>${esc(r.symbol)}</b> | ${esc(r.toolName)} | <code>$${r.priceUsdc.toFixed(2)} USDC</code> | Score: <code>${r.safetyScore}/100 (${esc(r.riskLabel)})</code> | <a href="${esc(r.solscanUrl)}">Solscan</a>`
    );
  }

  await transport({
    method: 'sendMessage',
    payload: {
      chat_id: chatId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    },
  });
}

async function sendSellerStudio(
  chatId: number,
  isPrivate: boolean,
  state: TelegramUserState,
  baseUrl: string,
  transport: TelegramTransport
): Promise<void> {
  const textHtml = [
    `<b>payKA Seller Studio  |  Launch in 60 Seconds</b>`,
    ``,
    `Turn your CoinGecko onchain check into a paid endpoint with zero Stripe account and zero custody.`,
    ``,
    `1. Choose live CoinGecko Analyst feeds (Pools, Top Holders, OHLCV, New Pools)`,
    `2. Set your price (<code>$0.05 - $2.00 USDC</code>) and Solana payout wallet`,
    `3. Publish to Cloudflare KV — instantly live across Telegram, Web, MCP, and Solana Blinks`,
    ``,
    `<b>Payout Model:</b> 95% of every USDC payment settles directly to your Solana wallet.`,
  ].join('\n');

  const keyboard: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [buildAppButton('Open Seller Studio', `${baseUrl}/?tg=1&view=seller-studio`, isPrivate)],
      [{ text: 'Browse Live Tools', callback_data: 'tools' }],
    ],
  };

  await sendVisualOrText({
    chatId,
    state,
    visualKey: 'seller',
    textHtml,
    replyMarkup: keyboard,
    baseUrl,
    transport,
  });
}

async function sendHelp(chatId: number, transport: TelegramTransport): Promise<void> {
  const textHtml = [
    `<b>payKA Telegram Bot Commands</b>`,
    ``,
    `<code>/start</code> — Overview and quick actions`,
    `<code>/tools</code> — Browse all 6 built-in CoinGecko tools + KV Seller Studio plugins`,
    `<code>/check &lt;mint_or_ticker&gt;</code> — Select a check for any Solana token (e.g. <code>/check BONK</code>)`,
    `<code>/pay &lt;tx_signature&gt;</code> — Verify a Solana USDC transfer signature for your pending check`,
    `<code>/cap [per_call] [daily]</code> — View or configure spend-cap guardrails (e.g. <code>/cap 0.50 5.00</code>)`,
    `<code>/receipts</code> — View your verified unlock history and Solscan links`,
    `<code>/sell</code> — Launch your own paid CoinGecko endpoint in 60 seconds`,
    `<code>/help</code> — Show this command list`,
    ``,
    `You can also paste any Solana mint address or write plain requests such as "check BONK", "whales on WIF", or "why did JUP move".`,
  ].join('\n');

  await transport({
    method: 'sendMessage',
    payload: {
      chat_id: chatId,
      text: textHtml,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    },
  });
}

// ---------------------------------------------------------------------------
// 8. Core Update Processor (Pure & Unit-Testable via Injectable Transport)
// ---------------------------------------------------------------------------

export async function processTelegramUpdate(
  update: TelegramUpdate,
  env: WorkerEnv,
  origin: string,
  transport: TelegramTransport
): Promise<{ handled: boolean; chatId?: number }> {
  const baseUrl = getBaseUrl(env, origin);

  // A. Handle Inline Button Callbacks
  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat?.id;
    const messageId = cq.message?.message_id;
    const isPrivate = (cq.message?.chat?.type || 'private') === 'private';
    const hasPhoto = Boolean(cq.message?.photo && cq.message.photo.length > 0);
    const data = (cq.data || '').trim();

    // Always acknowledge callback query so Telegram clears button loading spinner
    await transport({
      method: 'answerCallbackQuery',
      payload: { callback_query_id: cq.id },
    });

    if (!chatId) return { handled: false };
    const state = await loadTelegramUserState(chatId, env);

    if (data === 'tools') {
      await sendToolsCatalog(chatId, isPrivate, state, env, baseUrl, transport);
    } else if (data === 'sell') {
      await sendSellerStudio(chatId, isPrivate, state, baseUrl, transport);
    } else if (data === 'cap') {
      const capView = buildCapSettingsView(state);
      // Plain text edit or send (zero image spam)
      if (messageId && !hasPhoto) {
        await transport({
          method: 'editMessageText',
          payload: {
            chat_id: chatId,
            message_id: messageId,
            text: capView.textHtml,
            parse_mode: 'HTML',
            reply_markup: capView.replyMarkup,
          },
        });
      } else {
        await transport({
          method: 'sendMessage',
          payload: {
            chat_id: chatId,
            text: capView.textHtml,
            parse_mode: 'HTML',
            reply_markup: capView.replyMarkup,
          },
        });
      }
    } else if (data.startsWith('setcap:') || data.startsWith('setdaily:')) {
      const [prefix, valStr] = data.split(':');
      const val = Number(valStr);
      if (Number.isFinite(val) && val >= 0.05 && val <= 100) {
        if (prefix === 'setcap') {
          state.perCallCap = Number(val.toFixed(2));
        } else {
          state.dailyLimit = Number(val.toFixed(2));
        }
      }
      const capView = buildCapSettingsView(state);
      if (messageId && !hasPhoto) {
        await transport({
          method: 'editMessageText',
          payload: {
            chat_id: chatId,
            message_id: messageId,
            text: capView.textHtml,
            parse_mode: 'HTML',
            reply_markup: capView.replyMarkup,
          },
        });
      } else {
        await transport({
          method: 'sendMessage',
          payload: {
            chat_id: chatId,
            text: capView.textHtml,
            parse_mode: 'HTML',
            reply_markup: capView.replyMarkup,
          },
        });
      }
    } else if (data.startsWith('tk:')) {
      const mint = data.slice(3).trim();
      if (isValidSolanaMint(mint)) {
        const known = Object.values(KNOWN_SOLANA_TICKERS).find((t) => t.mint === mint);
        await sendTokenToolPicker(chatId, mint, known?.symbol, state, env, transport);
      }
    } else if (data.startsWith('run:')) {
      const slug = data.slice(4).trim();
      const plugin = await getPluginBySlug(slug, env);
      const mint = state.lastTokenMint || KNOWN_SOLANA_TICKERS.BONK.mint;
      if (!plugin || plugin.paused) {
        await transport({
          method: 'sendMessage',
          payload: {
            chat_id: chatId,
            text: `<b>Tool Not Found</b>\nRun <code>/tools</code> to view active live tools.`,
            parse_mode: 'HTML',
          },
        });
      } else {
        const known = Object.values(KNOWN_SOLANA_TICKERS).find((t) => t.mint === mint);
        await initiateToolCheckout({
          chatId,
          isPrivate,
          plugin,
          mint,
          symbolHint: known?.symbol,
          approvedOnce: false,
          state,
          env,
          baseUrl,
          transport,
        });
      }
    } else if (data === 'approve_once') {
      if (state.pendingCheck) {
        const plugin = await getPluginBySlug(state.pendingCheck.slug, env);
        if (plugin) {
          await initiateToolCheckout({
            chatId,
            isPrivate,
            plugin,
            mint: state.pendingCheck.mint,
            symbolHint: state.pendingCheck.symbolHint,
            quotePrice: state.pendingCheck.quotePrice,
            approvedOnce: true,
            state,
            env,
            baseUrl,
            transport,
          });
        }
      }
    } else if (data === 'check_pay') {
      if (!state.pendingCheck?.reference) {
        await transport({
          method: 'sendMessage',
          payload: {
            chat_id: chatId,
            text: `<b>No Active Payment Challenge</b>\nPaste a Solana token mint or ticker and select a tool first.`,
            parse_mode: 'HTML',
          },
        });
      } else {
        const lookup = await findTransactionSignatureByReference(state.pendingCheck.reference, env);
        if (lookup.found && lookup.signature) {
          await handlePaymentAndUnlock({
            chatId,
            isPrivate,
            signature: lookup.signature,
            state,
            env,
            baseUrl,
            transport,
          });
        } else {
          await transport({
            method: 'sendMessage',
            payload: {
              chat_id: chatId,
              text: `<b>Payment Not Confirmed Yet</b>\nNo confirmed Solana transfer was found yet for challenge <code>${esc(state.pendingCheck.challengeId || '')}</code>. Complete signing in your wallet and tap Check Payment Status again in a few seconds.`,
              parse_mode: 'HTML',
            },
          });
        }
      }
    } else if (data === 'dev_unlock') {
      if (isDemoSignatureAllowed(env)) {
        await handlePaymentAndUnlock({
          chatId,
          isPrivate,
          signature: `demo_tx_tg_${Date.now()}`,
          state,
          env,
          baseUrl,
          transport,
        });
      } else {
        await transport({
          method: 'sendMessage',
          payload: {
            chat_id: chatId,
            text: `<b>Production Mode Active</b>\nSandbox signatures are disabled. Complete checkout in the payKA Mini App or send a finalized Solana USDC tx signature.`,
            parse_mode: 'HTML',
          },
        });
      }
    } else if (data === 'cancel') {
      state.pendingCheck = null;
      const cancelText = `<b>Request Cancelled</b>\nNo funds moved. Paste any Solana token mint or send <code>/tools</code> when ready.`;
      if (messageId && hasPhoto) {
        await transport({
          method: 'editMessageCaption',
          payload: {
            chat_id: chatId,
            message_id: messageId,
            caption: cancelText,
            parse_mode: 'HTML',
          },
        });
      } else if (messageId) {
        await transport({
          method: 'editMessageText',
          payload: {
            chat_id: chatId,
            message_id: messageId,
            text: cancelText,
            parse_mode: 'HTML',
          },
        });
      } else {
        await transport({
          method: 'sendMessage',
          payload: { chat_id: chatId, text: cancelText, parse_mode: 'HTML' },
        });
      }
    }

    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  // B. Handle Text Messages & Commands
  const msg = update.message;
  const rawText = (msg?.text || msg?.caption || '').trim();
  if (!msg || !rawText) return { handled: false };

  const chatId = msg.chat.id;
  const isPrivate = (msg.chat.type || 'private') === 'private';
  const state = await loadTelegramUserState(chatId, env);

  // Strip @BotUsername suffix from slash commands (e.g. /tools@payKAbot)
  const parts = rawText.split(/\s+/);
  const cmd = parts[0].startsWith('/') ? parts[0].split('@')[0].toLowerCase() : '';
  const argText = parts.slice(1).join(' ').trim();

  if (cmd === '/start') {
    await sendWelcome(chatId, isPrivate, state, baseUrl, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/tools') {
    await sendToolsCatalog(chatId, isPrivate, state, env, baseUrl, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/help') {
    await sendHelp(chatId, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/sell') {
    await sendSellerStudio(chatId, isPrivate, state, baseUrl, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/receipts') {
    await sendReceipts(chatId, state, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/cap') {
    if (parts[1]) {
      const nextPerCall = Number(parts[1].replace(/^\$/, ''));
      if (Number.isFinite(nextPerCall) && nextPerCall >= 0.05 && nextPerCall <= 10) {
        state.perCallCap = Number(nextPerCall.toFixed(2));
      }
    }
    if (parts[2]) {
      const nextDaily = Number(parts[2].replace(/^\$/, ''));
      if (Number.isFinite(nextDaily) && nextDaily >= 0.1 && nextDaily <= 500) {
        state.dailyLimit = Number(nextDaily.toFixed(2));
      }
    }
    const capView = buildCapSettingsView(state);
    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: capView.textHtml,
        parse_mode: 'HTML',
        reply_markup: capView.replyMarkup,
      },
    });
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/pay') {
    const sig = extractSolanaSignature(argText);
    if (!sig) {
      await transport({
        method: 'sendMessage',
        payload: {
          chat_id: chatId,
          text: `<b>Missing Signature</b>\nUsage: <code>/pay &lt;confirmed_solana_tx_signature&gt;</code>`,
          parse_mode: 'HTML',
        },
      });
    } else {
      await handlePaymentAndUnlock({
        chatId,
        isPrivate,
        signature: sig,
        state,
        env,
        baseUrl,
        transport,
      });
    }
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  if (cmd === '/check') {
    const ref = extractTokenReference(argText);
    if (!ref) {
      await transport({
        method: 'sendMessage',
        payload: {
          chat_id: chatId,
          text: `<b>Provide a Solana Mint or Ticker</b>\nExample: <code>/check BONK</code> or <code>/check DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263</code>`,
          parse_mode: 'HTML',
        },
      });
      await saveTelegramUserState(state, env);
      return { handled: true, chatId };
    }
    const intendedSlug = detectIntendedToolSlug(argText);
    if (intendedSlug) {
      const plugin = await getPluginBySlug(intendedSlug, env);
      if (plugin) {
        state.lastTokenMint = ref.mint;
        await initiateToolCheckout({
          chatId,
          isPrivate,
          plugin,
          mint: ref.mint,
          symbolHint: ref.symbolHint,
          quotePrice: extractQuotePrice(argText),
          state,
          env,
          baseUrl,
          transport,
        });
        await saveTelegramUserState(state, env);
        return { handled: true, chatId };
      }
    }
    await sendTokenToolPicker(chatId, ref.mint, ref.symbolHint, state, env, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  // Non-command messages:
  // 1) If user pasted a Solana tx signature while a pendingCheck is active, verify it immediately
  const pastedSig = extractSolanaSignature(rawText);
  if (pastedSig && state.pendingCheck) {
    await handlePaymentAndUnlock({
      chatId,
      isPrivate,
      signature: pastedSig,
      state,
      env,
      baseUrl,
      transport,
    });
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  // 2) Detect Solana mint or known ticker in DM or group message
  const tokenRef = extractTokenReference(rawText);
  if (tokenRef) {
    state.lastTokenMint = tokenRef.mint;
    const intendedSlug = detectIntendedToolSlug(rawText);
    if (intendedSlug) {
      const plugin = await getPluginBySlug(intendedSlug, env);
      if (plugin) {
        await initiateToolCheckout({
          chatId,
          isPrivate,
          plugin,
          mint: tokenRef.mint,
          symbolHint: tokenRef.symbolHint,
          quotePrice: extractQuotePrice(rawText),
          state,
          env,
          baseUrl,
          transport,
        });
        await saveTelegramUserState(state, env);
        return { handled: true, chatId };
      }
    }
    await sendTokenToolPicker(chatId, tokenRef.mint, tokenRef.symbolHint, state, env, transport);
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  // 3) Only send fallback hint in private chats (stay quiet in group chats to avoid noise)
  if (isPrivate) {
    await transport({
      method: 'sendMessage',
      payload: {
        chat_id: chatId,
        text: [
          `<b>payKA Ready</b>`,
          `Paste any Solana token mint address (32-44 chars) or ticker (<code>BONK</code>, <code>JUP</code>, <code>WIF</code>, <code>POPCAT</code>) to run a live CoinGecko check, or send <code>/tools</code>.`,
        ].join('\n'),
        parse_mode: 'HTML',
      },
    });
    await saveTelegramUserState(state, env);
    return { handled: true, chatId };
  }

  return { handled: false, chatId };
}

// ---------------------------------------------------------------------------
// 9. Live Telegram Bot API HTTP Transport & Worker Route Handlers
// ---------------------------------------------------------------------------

function normalizeBotToken(raw: string | undefined): string {
  const cleaned = (raw || '').trim().replace(/^["']|["']$/g, '').trim();
  if (/^bot\d+:/i.test(cleaned)) {
    return cleaned.slice(3);
  }
  return cleaned;
}

function isValidBotTokenFormat(token: string): boolean {
  return /^\d{6,15}:[A-Za-z0-9_-]{25,}$/.test(token);
}

async function callTelegramApi(
  token: string,
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number; body?: unknown }> {
  const cleanToken = normalizeBotToken(token);
  const res = await fetch(`https://api.telegram.org/bot${cleanToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const rawText = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(rawText);
  } catch {
    body = {
      http_status: res.status,
      non_json_response: rawText.slice(0, 180),
    };
  }
  return { ok: res.ok, status: res.status, body };
}

/**
 * GET /api/v1/telegram/status — Safe diagnostics endpoint (never prints secrets).
 */
export function handleTelegramStatus(request: Request, env: WorkerEnv): Response {
  const url = new URL(request.url);
  const baseUrl = getBaseUrl(env, url.origin);
  const cleanToken = normalizeBotToken(env.TELEGRAM_BOT_TOKEN);
  return jsonResponse({
    ok: true,
    service: 'payKA Telegram Bot Webhook',
    bot_token_configured: Boolean(cleanToken),
    bot_token_format_valid: isValidBotTokenFormat(cleanToken),
    webhook_secret_configured: Boolean((env.TELEGRAM_WEBHOOK_SECRET || '').trim()),
    webhook_url: `${baseUrl}/api/v1/telegram/webhook`,
    mini_app_url: `${baseUrl}/?tg=1`,
    zero_emoji_policy: true,
    anti_spam_visual_cooldown_ms: IMAGE_DEDUP_COOLDOWN_MS,
    visuals_count: Object.keys(TELEGRAM_VISUAL_FILES).length,
    visuals_base_url: `${baseUrl}/assets/tg/`,
    commands: ['/start', '/tools', '/check', '/pay', '/cap', '/receipts', '/sell', '/help'],
  });
}

/**
 * POST /api/v1/telegram/webhook — Receives Telegram Bot API updates.
 */
export async function handleTelegramWebhook(request: Request, env: WorkerEnv): Promise<Response> {
  const expectedSecret = (env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (expectedSecret) {
    const provided = (request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '').trim();
    if (provided !== expectedSecret) {
      return jsonResponse(
        { ok: false, error: 'invalid_webhook_secret', message: 'Invalid Telegram webhook secret token.' },
        401
      );
    }
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return jsonResponse({ ok: false, error: 'invalid_json', message: 'Expected Telegram Update JSON.' }, 400);
  }

  const token = (env.TELEGRAM_BOT_TOKEN || '').trim();
  const origin = new URL(request.url).origin;
  const actionsDispatched: Array<{ method: string; visualKey?: string; delivered: boolean }> = [];

  const transport: TelegramTransport = async (action) => {
    if (!token) {
      actionsDispatched.push({
        method: action.method,
        visualKey: action.visualKey,
        delivered: false,
      });
      return;
    }
    const res = await callTelegramApi(token, action.method, action.payload);
    // If photo fetch or HTML formatting fails transiently, fall back to safe plain text (no parse_mode)
    if (!res.ok && action.method === 'sendPhoto') {
      const rawCaption = String(action.payload.caption || 'payKA update');
      const plainText = rawCaption.replace(/<[^>]+>/g, '');
      const fb = await callTelegramApi(token, 'sendMessage', {
        chat_id: action.payload.chat_id,
        text: plainText,
        ...(action.payload.reply_markup ? { reply_markup: action.payload.reply_markup } : {}),
      });
      actionsDispatched.push({ method: 'sendMessage_fallback', delivered: fb.ok });
      return;
    }
    actionsDispatched.push({
      method: action.method,
      visualKey: action.visualKey,
      delivered: res.ok,
    });
  };

  const result = await processTelegramUpdate(update, env, origin, transport);

  return jsonResponse({
    ok: true,
    handled: result.handled,
    bot_token_configured: Boolean(token),
    actions_count: actionsDispatched.length,
  });
}

/**
 * POST /api/v1/telegram/setup — Registers webhook URL & zero-emoji slash command menu with Telegram.
 */
export async function handleTelegramSetup(request: Request, env: WorkerEnv): Promise<Response> {
  const token = normalizeBotToken(env.TELEGRAM_BOT_TOKEN);
  if (!token) {
    return jsonResponse(
      {
        ok: false,
        error: 'missing_bot_token',
        message: 'Set TELEGRAM_BOT_TOKEN via `npx wrangler secret put TELEGRAM_BOT_TOKEN` first.',
      },
      400
    );
  }
  if (!isValidBotTokenFormat(token)) {
    return jsonResponse(
      {
        ok: false,
        error: 'invalid_bot_token_format',
        message:
          'TELEGRAM_BOT_TOKEN does not match BotFather format (expected <digits>:<token>, e.g. 7123456789:AAH...). Re-upload via `npx wrangler secret put TELEGRAM_BOT_TOKEN`.',
      },
      400
    );
  }

  const secret = (env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (secret) {
    const provided = (request.headers.get('X-Telegram-Setup-Secret') || '').trim();
    if (provided !== secret) {
      return jsonResponse(
        {
          ok: false,
          error: 'unauthorized_setup',
          message: 'Provide matching X-Telegram-Setup-Secret header to run setup.',
        },
        401
      );
    }
  }

  const origin = new URL(request.url).origin;
  const baseUrl = getBaseUrl(env, origin);
  const webhookUrl = `${baseUrl}/api/v1/telegram/webhook`;

  const webhookPayload: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ['message', 'callback_query'],
  };
  if (secret) {
    webhookPayload.secret_token = secret;
  }

  const [setWebhookRes, setCommandsRes] = await Promise.all([
    callTelegramApi(token, 'setWebhook', webhookPayload),
    callTelegramApi(token, 'setMyCommands', {
      commands: [
        { command: 'start', description: 'Open payKA vending machine and quick actions' },
        { command: 'tools', description: 'Browse live CoinGecko tools and Seller Studio plugins' },
        { command: 'check', description: 'Check a Solana mint or ticker (e.g. /check BONK)' },
        { command: 'pay', description: 'Verify a Solana USDC payment tx signature' },
        { command: 'cap', description: 'Configure per-call and daily USDC spend caps' },
        { command: 'receipts', description: 'View verified unlock receipts and Solscan links' },
        { command: 'sell', description: 'Launch a paid CoinGecko endpoint in 60 seconds' },
        { command: 'help', description: 'Show command reference' },
      ],
    }),
  ]);

  return jsonResponse({
    ok: setWebhookRes.ok && setCommandsRes.ok,
    webhook_url: webhookUrl,
    webhook_secret_enabled: Boolean(secret),
    set_webhook: setWebhookRes.body,
    set_commands: setCommandsRes.body,
  });
}

/**
 * POST /api/v1/telegram/deliver — HMAC-authenticated callback allowing the payKA Mini App
 * to deliver an already-unlocked, verified report card straight back into the user's Telegram chat (P0-7).
 */
export async function handleTelegramDeliver(request: Request, env: WorkerEnv): Promise<Response> {
  const token = normalizeBotToken(env.TELEGRAM_BOT_TOKEN);
  if (!token) {
    return jsonResponse({ ok: false, error: 'bot_not_configured' }, 400);
  }

  let body: {
    chatId?: number;
    challengeId?: string;
    deliverToken?: string;
    slug?: string;
    mint?: string;
    signature?: string;
  };
  try {
    body = (await request.json()) as any;
  } catch {
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }

  const chatId = Number(body.chatId);
  const challengeId = String(body.challengeId || '').trim();
  const deliverToken = String(body.deliverToken || '').trim();
  const signature = String(body.signature || '').trim();

  if (!Number.isFinite(chatId) || !challengeId || !deliverToken || !signature) {
    return jsonResponse({ ok: false, error: 'missing_fields' }, 400);
  }

  const expectedToken = await computeTelegramDeliverToken(chatId, challengeId, env);
  if (deliverToken !== expectedToken) {
    return jsonResponse({ ok: false, error: 'invalid_deliver_token' }, 401);
  }

  const state = await loadTelegramUserState(chatId, env);
  if (!state.pendingCheck || state.pendingCheck.challengeId !== challengeId) {
    return jsonResponse({ ok: false, error: 'challenge_not_pending' }, 404);
  }

  const origin = new URL(request.url).origin;
  const baseUrl = getBaseUrl(env, origin);
  let delivered = false;
  const transport: TelegramTransport = async (action) => {
    const res = await callTelegramApi(token, action.method, action.payload);
    if (res.ok) delivered = true;
  };

  await handlePaymentAndUnlock({
    chatId,
    isPrivate: chatId > 0,
    signature,
    state,
    env,
    baseUrl,
    transport,
  });
  await saveTelegramUserState(state, env);

  return jsonResponse({ ok: delivered });
}
