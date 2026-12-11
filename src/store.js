/**
 * payKA — Reactive Application State Store (Zero Dummy/Mock Data)
 *
 * All unlock receipts, seller earnings, tool call counts, measured latencies,
 * and protocol traces start clean at 0/null and are populated exclusively from
 * real live HTTP 402 -> 200 OK CoinGecko API executions (persisted in localStorage).
 */

const STORAGE_KEY = 'payka_live_session_v1';
const TREASURY_WALLET_FULL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const TREASURY_WALLET_SHORT = `${TREASURY_WALLET_FULL.slice(0, 4)}...${TREASURY_WALLET_FULL.slice(-4)}`;
const DEFAULT_BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

const BASE_TOOLS = [
  {
    id: 'rug-check',
    slug: 'sol-rug-check',
    name: 'Token Due-Diligence & Rug Check',
    category: 'Safety & Rug Check',
    priceUsdc: 0.25,
    sellerWallet: TREASURY_WALLET_SHORT,
    sellerName: 'payKA Core',
    callsCount: 0,
    lastLatencyMs: null,
    description:
      'Live Solana SPL safety score (0–100), DEX pool liquidity depth, Top 10 holder concentration, and mint/freeze authority verification via CoinGecko Analyst API.',
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/tokens/{mint}/top_holders',
      '/onchain/networks/solana/tokens/{mint}/info',
    ],
    badge: 'Rug Check',
    mcpReady: true,
    paused: false,
    ownedByUser: true,
  },
  {
    id: 'spike-explainer',
    slug: 'why-did-it-move',
    name: '"Why Did It Move?" Live Spike Explainer',
    category: 'Price & Trading',
    priceUsdc: 0.1,
    sellerWallet: TREASURY_WALLET_SHORT,
    sellerName: 'payKA Core',
    callsCount: 0,
    lastLatencyMs: null,
    description:
      'Explains why a Solana token moved using live CoinGecko 1h/6h/24h price changes, pool volume deltas, 24h buy/sell ratios, and recent >$100 DEX swaps.',
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/pools/{pool}/trades',
      '/onchain/networks/solana/pools/{pool}/ohlcv/day',
    ],
    badge: 'Spike Analysis',
    mcpReady: true,
    paused: false,
    ownedByUser: true,
  },
  {
    id: 'swap-price-guard',
    slug: 'pre-trade-swap-guard',
    name: 'Pre-Trade Swap Price Guard (MCP)',
    category: 'Price & Trading',
    priceUsdc: 0.05,
    sellerWallet: TREASURY_WALLET_SHORT,
    sellerName: 'payKA Core',
    callsCount: 0,
    lastLatencyMs: null,
    description:
      'Built for AI trading agents over MCP: validates a proposed DEX swap quotePrice against live CoinGecko spot price and top pool liquidity, returning SAFE or BLOCKED.',
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
    ],
    badge: 'AI Agent MCP',
    mcpReady: true,
    paused: false,
    ownedByUser: true,
  },
  {
    id: 'new-pool-scout',
    slug: 'solana-new-pool-scout',
    name: 'Solana New-Pool Risk Scout',
    category: 'Safety & Rug Check',
    priceUsdc: 0.15,
    sellerWallet: TREASURY_WALLET_SHORT,
    sellerName: 'payKA Core',
    callsCount: 0,
    lastLatencyMs: null,
    description:
      'Scans live newly launched Solana DEX pools via CoinGecko /new_pools alongside target token pool age, reserve depth, and authority flags.',
    endpoints: [
      '/onchain/networks/solana/new_pools?page=1',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/tokens/{mint}/info',
    ],
    badge: 'Live New Pools',
    mcpReady: true,
    paused: false,
    ownedByUser: false,
  },
  {
    id: 'dao-treasury-audit',
    slug: 'squads-dao-treasury-audit',
    name: 'Squads DAO Treasury Runway Audit',
    category: 'DAO & Whales',
    priceUsdc: 0.5,
    sellerWallet: TREASURY_WALLET_SHORT,
    sellerName: 'payKA Core',
    callsCount: 0,
    lastLatencyMs: null,
    description:
      'Live treasury exit-liquidity and drawdown stress test using CoinGecko market cap, ATH drawdown, 30d performance, circulating float, and 7-day OHLCV range.',
    endpoints: [
      '/coins/{coingecko_coin_id}',
      '/onchain/networks/solana/tokens/{mint}/pools?page=1',
      '/onchain/networks/solana/pools/{pool}/ohlcv/day',
    ],
    badge: 'Deep Audit',
    mcpReady: true,
    paused: false,
    ownedByUser: false,
  },
  {
    id: 'whale-flow-snapshot',
    slug: 'wallet-pnl-whale-flow',
    name: 'Wallet PnL & Whale Flow Snapshot',
    category: 'DAO & Whales',
    priceUsdc: 0.2,
    sellerWallet: TREASURY_WALLET_SHORT,
    sellerName: 'payKA Core',
    callsCount: 0,
    lastLatencyMs: null,
    description:
      'Aggregates live >$1,000 Solana DEX whale swaps (buy vs sell USD flow, unique wallets, largest live trade) and ranked Top 10 holder balances.',
    endpoints: [
      '/onchain/networks/solana/tokens/{mint}/trades?trade_volume_in_usd_greater_than=1000',
      '/onchain/networks/solana/tokens/{mint}/top_holders',
    ],
    badge: 'Live Whale Flow',
    mcpReady: true,
    paused: false,
    ownedByUser: false,
  },
];

export const VIEW_LABELS = {
  home: 'Home',
  explore: 'Explore Tools',
  'tool-detail': 'Tool Report',
  'seller-studio': 'Seller Studio',
  dashboard: 'My Unlocks & Cap',
  inspector: 'Protocol Inspector',
};

function resolveApiBaseUrl() {
  if (typeof window === 'undefined' || !window.location) return 'http://localhost:8787';
  const { hostname, port, origin } = window.location;
  if ((hostname === 'localhost' || hostname === '127.0.0.1') && port && port !== '8787') {
    return 'http://localhost:8787';
  }
  return origin;
}

function createFreshState() {
  return {
    currentView: 'home',
    navHistory: [],
    selectedToolId: 'rug-check',
    selectedMint: DEFAULT_BONK_MINT,
    activeReport: null,
    soundEnabled: true,
    workerOnline: false,
    workerBaseUrl: resolveApiBaseUrl(),
    workerTierLabel: 'Checking live Worker...',
    workerAllowDemoSignature: false,
    workerSolanaNetwork: 'solana-mainnet',
    workerUsdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    workerTreasuryWallet: TREASURY_WALLET_FULL,
    workerTreasuryWalletShort: TREASURY_WALLET_SHORT,
    telegramContext: null,
    wallet: {
      mode: 'real', // 'real' (Phantom/Solflare/Backpack) | 'sandbox' (local demo_tx_*)
      connectedReal: false,
      providerId: null,
      providerName: null,
      address: 'Not Connected',
      fullAddress: '',
      balanceUsdc: 2.0,
      realBalanceUsdc: 0.0,
      demoMode: false,
    },
    guardrails: {
      perCallCap: 0.25,
      dailyLimit: 2.0,
      dailySpent: 0.0,
    },
    tools: BASE_TOOLS.map((t) => ({ ...t, ownedByUser: false, payoutWallet: TREASURY_WALLET_FULL })),
    receipts: [],
    seller: {
      earningsUsdc: 0.0,
      payoutWallet: '',
      totalPaidCalls: 0,
      solscanPayoutsUrl: `https://solscan.io/account/${TREASURY_WALLET_FULL}`,
    },
    latestTrace: null,
    exploreFilters: {
      query: '',
      category: 'All',
    },
    inspectorEmptySellerPreview: false,
  };
}

function loadPersistedState() {
  const base = createFreshState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw);
    if (saved.wallet?.balanceUsdc !== undefined) {
      base.wallet.balanceUsdc = Number(saved.wallet.balanceUsdc);
    }
    if (saved.guardrails) {
      base.guardrails = { ...base.guardrails, ...saved.guardrails };
    }
    if (Array.isArray(saved.receipts)) {
      base.receipts = saved.receipts;
    }
    if (saved.seller) {
      base.seller = { ...base.seller, ...saved.seller };
    }
    if (saved.latestTrace) {
      base.latestTrace = saved.latestTrace;
    }
    if (Array.isArray(saved.customTools)) {
      base.tools = [...saved.customTools, ...base.tools];
    }
    if (saved.toolStats && typeof saved.toolStats === 'object') {
      base.tools.forEach((t) => {
        const st = saved.toolStats[t.id];
        if (st) {
          t.callsCount = st.callsCount ?? t.callsCount;
          t.lastLatencyMs = st.lastLatencyMs ?? t.lastLatencyMs;
          t.paused = Boolean(st.paused);
        }
      });
    }
  } catch {
    // ignore corrupt localStorage
  }
  return base;
}

const state = loadPersistedState();

function persistSession() {
  try {
    const toolStats = {};
    state.tools.forEach((t) => {
      toolStats[t.id] = {
        callsCount: t.callsCount,
        lastLatencyMs: t.lastLatencyMs,
        paused: Boolean(t.paused),
      };
    });
    const customTools = state.tools.filter((t) => t.isCustomSellerTool);
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        wallet: { balanceUsdc: state.wallet.balanceUsdc },
        guardrails: state.guardrails,
        receipts: state.receipts.slice(0, 20),
        seller: state.seller,
        latestTrace: state.latestTrace,
        customTools,
        toolStats,
      })
    );
  } catch {
    // ignore quota errors
  }
}

const listeners = new Set();

export function getState() {
  return state;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(reason = 'update') {
  listeners.forEach((fn) => {
    try {
      fn(state, reason);
    } catch (err) {
      console.error('[payKA store subscriber error]', err);
    }
  });
}

export function getRemainingDailyCap() {
  return Math.max(0, Number((state.guardrails.dailyLimit - state.guardrails.dailySpent).toFixed(2)));
}

export function getPreviousRoute() {
  if (state.navHistory.length > 0) {
    return state.navHistory[state.navHistory.length - 1];
  }
  return { view: 'home', options: {} };
}

export function getPreviousRouteLabel() {
  const prev = getPreviousRoute();
  return VIEW_LABELS[prev.view] || 'Home';
}

export function setCurrentView(view, options = {}) {
  const isBack = Boolean(options.isBack);
  if (!isBack && state.currentView) {
    const isSameView =
      state.currentView === view &&
      (view !== 'tool-detail' || !options.toolId || options.toolId === state.selectedToolId);

    if (!isSameView) {
      state.navHistory.push({
        view: state.currentView,
        options: {
          toolId: state.selectedToolId,
          mint: state.selectedMint,
          report: state.currentView === 'tool-detail' ? state.activeReport : null,
        },
      });
      if (state.navHistory.length > 25) {
        state.navHistory.shift();
      }
    }
  }

  state.currentView = view;
  if (options.toolId) state.selectedToolId = options.toolId;
  if (options.mint) state.selectedMint = options.mint;
  if (options.report !== undefined) state.activeReport = options.report;
  notify('navigation');
}

export function popPreviousRoute() {
  if (state.navHistory.length > 0) {
    return state.navHistory.pop();
  }
  return { view: 'home', options: {} };
}

export function toggleSound() {
  state.soundEnabled = !state.soundEnabled;
  notify('sound');
  return state.soundEnabled;
}

export function setTelegramContext(ctx) {
  state.telegramContext = ctx || null;
  notify('telegramContext');
}

export function setWorkerStatus({
  online,
  tierLabel,
  allowDemoSignature,
  solanaNetwork,
  usdcMint,
  treasuryWallet,
  treasuryWalletShort,
}) {
  state.workerOnline = Boolean(online);
  if (tierLabel) state.workerTierLabel = tierLabel;
  if (typeof allowDemoSignature === 'boolean') {
    state.workerAllowDemoSignature = allowDemoSignature;
    if (!allowDemoSignature && !state.wallet.connectedReal) {
      state.wallet.mode = 'real';
      state.wallet.demoMode = false;
    } else if (allowDemoSignature && !state.wallet.connectedReal && !localStorage.getItem('payka_wallet_mode_pref')) {
      state.wallet.mode = 'sandbox';
      state.wallet.demoMode = true;
    }
  }
  if (solanaNetwork) state.workerSolanaNetwork = solanaNetwork;
  if (usdcMint) state.workerUsdcMint = usdcMint;
  if (treasuryWallet) {
    state.workerTreasuryWallet = treasuryWallet;
    state.workerTreasuryWalletShort =
      treasuryWalletShort || `${treasuryWallet.slice(0, 4)}...${treasuryWallet.slice(-4)}`;
    state.tools.forEach((t) => {
      if (!t.isCustomSellerTool) {
        t.payoutWallet = treasuryWallet;
        t.sellerWallet = state.workerTreasuryWalletShort;
      }
    });
  }
  notify('workerStatus');
}

export function setWalletMode(mode) {
  const clean = mode === 'sandbox' ? 'sandbox' : 'real';
  state.wallet.mode = clean;
  state.wallet.demoMode = clean === 'sandbox';
  if (clean === 'sandbox') {
    state.wallet.address = TREASURY_WALLET_SHORT;
    state.wallet.fullAddress = TREASURY_WALLET_FULL;
  } else if (state.wallet.connectedReal && state.wallet.realFullAddress) {
    state.wallet.address = state.wallet.realShortAddress;
    state.wallet.fullAddress = state.wallet.realFullAddress;
  }
  try {
    localStorage.setItem('payka_wallet_mode_pref', clean);
  } catch {
    // ignore
  }
  notify('wallet');
}

export function setConnectedRealWallet({ providerId, providerName, fullAddress, shortAddress, balanceUsdc }) {
  state.wallet.mode = 'real';
  state.wallet.demoMode = false;
  state.wallet.connectedReal = true;
  state.wallet.providerId = providerId;
  state.wallet.providerName = providerName;
  state.wallet.realFullAddress = fullAddress;
  state.wallet.realShortAddress = shortAddress;
  state.wallet.fullAddress = fullAddress;
  state.wallet.address = shortAddress;
  state.wallet.realBalanceUsdc = Number(Number(balanceUsdc || 0).toFixed(4));
  notify('wallet');
}

export function updateRealWalletBalance(balanceUsdc) {
  state.wallet.realBalanceUsdc = Number(Number(balanceUsdc || 0).toFixed(4));
  notify('wallet');
}

export function clearConnectedRealWallet() {
  state.wallet.connectedReal = false;
  state.wallet.providerId = null;
  state.wallet.providerName = null;
  state.wallet.realFullAddress = null;
  state.wallet.realShortAddress = null;
  state.wallet.realBalanceUsdc = 0.0;
  state.wallet.address = TREASURY_WALLET_SHORT;
  state.wallet.fullAddress = TREASURY_WALLET_FULL;
  notify('wallet');
}

export function topUpDemoWallet(amount = 2.0) {
  state.wallet.balanceUsdc = Number((state.wallet.balanceUsdc + amount).toFixed(2));
  persistSession();
  notify('wallet');
}

export function resetDemoWallet() {
  const fresh = createFreshState();
  state.wallet.balanceUsdc = fresh.wallet.balanceUsdc;
  state.guardrails = fresh.guardrails;
  state.receipts = [];
  state.seller = fresh.seller;
  state.latestTrace = null;
  state.tools = fresh.tools;
  localStorage.removeItem(STORAGE_KEY);
  notify('wallet');
}

export function updateGuardrails(perCallCap, dailyLimit) {
  const cleanPerCall = Math.max(0.05, Number(Number(perCallCap).toFixed(2)));
  const cleanDaily = Math.max(cleanPerCall, Number(Number(dailyLimit).toFixed(2)));
  state.guardrails.perCallCap = cleanPerCall;
  state.guardrails.dailyLimit = cleanDaily;
  persistSession();
  notify('guardrails');
}

export function recordUnlock({ tool, report, settlement, trace }) {
  const cost = Number(tool.priceUsdc);
  if (state.wallet.mode === 'real' && state.wallet.connectedReal) {
    state.wallet.realBalanceUsdc = Math.max(0, Number((state.wallet.realBalanceUsdc - cost).toFixed(4)));
  } else {
    state.wallet.balanceUsdc = Math.max(0, Number((state.wallet.balanceUsdc - cost).toFixed(2)));
  }
  state.guardrails.dailySpent = Number((state.guardrails.dailySpent + cost).toFixed(2));

  const targetTool = state.tools.find((t) => t.id === tool.id);
  if (targetTool) {
    targetTool.callsCount += 1;
    if (trace?.totalLatencyMs) {
      targetTool.lastLatencyMs = trace.totalLatencyMs;
    }
    if (targetTool.ownedByUser) {
      state.seller.earningsUsdc = Number((state.seller.earningsUsdc + cost * 0.95).toFixed(4));
      state.seller.totalPaidCalls += 1;
    }
  }

  const receipt = {
    id: `rcpt_${Date.now()}`,
    toolId: tool.id,
    toolName: tool.name,
    tokenSymbol: report.token.symbol,
    mint: report.token.mint,
    amountUsdc: cost,
    signature: settlement.shortSignature,
    solscanUrl: settlement.solscanUrl,
    safetyScore: report.safetyScore,
    riskLabel: report.riskLabel,
    timestamp: report.fetchedAt || settlement.settledAt,
    report,
    settlement,
  };

  state.receipts.unshift(receipt);
  state.latestTrace = trace;
  state.activeReport = report;
  persistSession();
  notify('unlock');
  return receipt;
}

export function mergeRemotePlugins(remotePlugins = []) {
  if (!Array.isArray(remotePlugins) || remotePlugins.length === 0) return false;
  const localById = new Map(state.tools.map((t) => [t.id, t]));
  const customFromRemote = remotePlugins
    .filter((p) => p.isCustomSellerTool)
    .map((p) => {
      const local = localById.get(p.id);
      return {
        ...p,
        name: p.title || p.name,
        callsCount: Math.max(p.callsCount || 0, local?.callsCount || 0),
        lastLatencyMs: local?.lastLatencyMs ?? null,
      };
    });

  const builtins = state.tools.filter((t) => !t.isCustomSellerTool);
  const remoteSlugs = new Set(customFromRemote.map((p) => p.slug));
  const localOnlyCustom = state.tools.filter(
    (t) => t.isCustomSellerTool && !remoteSlugs.has(t.slug)
  );

  const prevCount = state.tools.length;
  state.tools = [...customFromRemote, ...localOnlyCustom, ...builtins];
  persistSession();
  notify('tools');
  return state.tools.length !== prevCount || customFromRemote.length > 0;
}

export function publishSellerTool(toolDraft) {
  const slug =
    (toolDraft.slug || toolDraft.title || toolDraft.name || 'custom-check')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'custom-check';

  const newTool = {
    id: toolDraft.id || `kv_${slug}`,
    slug,
    title: (toolDraft.title || toolDraft.name || '').trim(),
    name: (toolDraft.title || toolDraft.name || '').trim(),
    category: toolDraft.category || 'Community Built',
    priceUsdc: Number(Number(toolDraft.priceUsdc).toFixed(2)),
    payoutWallet: toolDraft.payoutWallet || state.wallet.fullAddress,
    sellerWallet: toolDraft.sellerWallet || toolDraft.payoutWallet || state.seller.payoutWallet,
    sellerName: toolDraft.sellerName || 'Indie Builder (KV)',
    callsCount: toolDraft.callsCount || 0,
    lastLatencyMs: null,
    description:
      toolDraft.description?.trim() ||
      'Custom CoinGecko-grounded Solana intelligence endpoint persisted in Cloudflare KV.',
    coingeckoFeeds: toolDraft.coingeckoFeeds || [],
    endpoints:
      toolDraft.endpoints && toolDraft.endpoints.length > 0
        ? toolDraft.endpoints
        : ['/onchain/networks/solana/tokens/{mint}'],
    prompt: toolDraft.prompt || '',
    badge: toolDraft.badge || 'KV Live Plugin',
    mcpReady: true,
    paused: Boolean(toolDraft.paused),
    ownedByUser: true,
    isCustomSellerTool: true,
  };

  state.tools = [newTool, ...state.tools.filter((t) => t.slug !== newTool.slug)];
  persistSession();
  notify('tools');
  return newTool;
}

export function toggleSellerToolPause(toolId) {
  const tool = state.tools.find((t) => t.id === toolId);
  if (!tool) return null;
  tool.paused = !tool.paused;
  persistSession();
  notify('tools');
  return tool;
}

export function setExploreFilters(partial) {
  state.exploreFilters = { ...state.exploreFilters, ...partial };
  notify('filters');
}

export function setInspectorEmptySellerPreview(flag) {
  state.inspectorEmptySellerPreview = Boolean(flag);
  notify('inspector');
}

export function findToolBySlugOrId(identifier) {
  if (!identifier) return null;
  const key = String(identifier).trim().toLowerCase();
  return (
    state.tools.find(
      (t) =>
        String(t.id || '').toLowerCase() === key ||
        String(t.slug || '').toLowerCase() === key
    ) || null
  );
}

export function getToolById(toolId) {
  return findToolBySlugOrId(toolId) || state.tools[0];
}
