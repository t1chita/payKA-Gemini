/**
 * payKA — Main Application Bootstrap, Tab Router & Global Header/Footer Wiring
 */

import {
  getState,
  subscribe,
  setCurrentView,
  popPreviousRoute,
  getRemainingDailyCap,
  toggleSound,
  setWorkerStatus,
  mergeRemotePlugins,
} from './store.js';
import { probeWorkerHealth, fetchRemotePlugins } from './services/paymentService.js';
import { drawHeaderLogoCoin } from './ui/roughGraphics.js';
import { clearAnnotations } from './ui/annotations.js';
import { playClick } from './ui/soundFX.js';
import { openWalletModal, showToast, refreshWiredElements } from './ui/components.js';

import { renderHomeView } from './views/homeView.js';
import { renderExploreView } from './views/exploreView.js';
import { renderToolDetailView } from './views/toolDetailView.js';
import { renderSellerStudioView } from './views/sellerStudioView.js';
import { renderDashboardView } from './views/dashboardView.js';
import { renderInspectorView } from './views/inspectorView.js';

const TAB_VIEWS = ['home', 'explore', 'seller-studio', 'dashboard', 'inspector'];

let isSyncingTabs = false;

/**
 * Updates the persistent header utility cluster (Spend-Cap Pill, Sound Toggle, Wallet Balance).
 */
function syncGlobalHeader() {
  const state = getState();
  const remaining = getRemainingDailyCap();

  const capPill = document.getElementById('header-cap-pill');
  if (capPill) {
    capPill.textContent = `Cap: $${state.guardrails.perCallCap.toFixed(2)}/call · $${remaining.toFixed(2)} left`;
    capPill.classList.remove('cap-warning', 'cap-danger');
    if (remaining <= 0.25) {
      capPill.classList.add('cap-danger');
    } else if (remaining <= 0.75) {
      capPill.classList.add('cap-warning');
    }
  }

  const soundBtn = document.getElementById('sound-toggle-btn');
  if (soundBtn) {
    soundBtn.textContent = state.soundEnabled ? '🔊 Sound: ON' : '🔇 Sound: OFF';
  }

  const modeBtn = document.getElementById('mode-toggle-btn');
  if (modeBtn) {
    const isOnline = Boolean(state.workerOnline);
    modeBtn.textContent = isOnline ? '● Live CoinGecko Pro' : '○ Worker Offline (:8787)';
    modeBtn.classList.toggle('is-live', isOnline);
    modeBtn.classList.toggle('is-mock', !isOnline);
    modeBtn.title = isOnline
      ? `Connected to ${state.workerBaseUrl} — ${state.workerTierLabel}`
      : 'Click to re-check local Worker at http://localhost:8787/health';
  }

  const walletBtn = document.getElementById('wallet-btn');
  if (walletBtn) {
    if (state.wallet.mode === 'real') {
      walletBtn.textContent = state.wallet.connectedReal
        ? `${state.wallet.providerName} · ${state.wallet.address} · $${Number(state.wallet.realBalanceUsdc || 0).toFixed(2)}`
        : 'Connect Solana Wallet';
    } else {
      walletBtn.textContent = `Demo · ${state.wallet.address} · $${state.wallet.balanceUsdc.toFixed(2)}`;
    }
  }

  // Keep <wired-tabs> active highlight synchronized with current route
  const tabsEl = document.getElementById('main-nav-tabs');
  if (tabsEl) {
    const activeTabName =
      state.currentView === 'tool-detail' ? 'explore' : state.currentView;
    if (TAB_VIEWS.includes(activeTabName) && tabsEl.selected !== activeTabName) {
      isSyncingTabs = true;
      tabsEl.selected = activeTabName;
      setTimeout(() => {
        isSyncingTabs = false;
      }, 30);
    }
  }

  refreshWiredElements(document.querySelector('.global-header'));
}

/**
 * Renders the currently active view into #app-view with clean annotation teardown.
 */
function renderCurrentView(routeOptions = {}) {
  const appView = document.getElementById('app-view');
  if (!appView) return;

  clearAnnotations();
  const state = getState();

  switch (state.currentView) {
    case 'home':
      renderHomeView(appView, navigate);
      break;
    case 'explore':
      renderExploreView(appView, navigate, goBack);
      break;
    case 'tool-detail':
      renderToolDetailView(appView, navigate, {
        resetFromRoute: true,
        ...routeOptions,
      }, goBack);
      break;
    case 'seller-studio':
      renderSellerStudioView(appView, navigate, goBack);
      break;
    case 'dashboard':
      renderDashboardView(appView, navigate, goBack);
      break;
    case 'inspector':
      renderInspectorView(appView, navigate, goBack);
      break;
    default:
      renderHomeView(appView, navigate);
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
}

/**
 * Central view router.
 */
export function navigate(view, options = {}) {
  setCurrentView(view, options);
  syncGlobalHeader();
  renderCurrentView(options);
}

/**
 * Navigates back to the previous page in navigation history (fallback: Home).
 */
export function goBack() {
  const prev = popPreviousRoute();
  const opts = { ...(prev.options || {}), isBack: true };
  setCurrentView(prev.view, opts);
  syncGlobalHeader();
  renderCurrentView(opts);
}

/**
 * Initializes persistent header graphics, listeners, and mounts the default Home view.
 */
function bootstrap() {
  // Draw Rough.js vending-coin icon in global header
  drawHeaderLogoCoin(document.getElementById('header-logo-coin'));

  // Brand logo click -> Home
  const brandTrigger = document.getElementById('brand-home-trigger');
  if (brandTrigger) {
    const goHome = () => {
      playClick();
      navigate('home');
    };
    brandTrigger.addEventListener('click', goHome);
    brandTrigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        goHome();
      }
    });
  }

  // Wired Tabs navigation (wired-elements 3.0 updates tabsEl.selected & <wired-tab> .hidden class without firing a 'selected' event)
  const tabsEl = document.getElementById('main-nav-tabs');
  if (tabsEl) {
    const syncFromTabs = () => {
      if (isSyncingTabs) return;
      const selected = tabsEl.selected || tabsEl.getAttribute('selected');
      if (selected && TAB_VIEWS.includes(selected) && selected !== getState().currentView) {
        playClick();
        navigate(selected);
      }
    };

    tabsEl.addEventListener('selected', (e) => {
      if (isSyncingTabs) return;
      const selected = e.detail?.selected || tabsEl.selected;
      if (selected && TAB_VIEWS.includes(selected) && selected !== getState().currentView) {
        playClick();
        navigate(selected);
      }
    });

    tabsEl.addEventListener('click', () => {
      queueMicrotask(syncFromTabs);
      requestAnimationFrame(syncFromTabs);
    });

    tabsEl.addEventListener('keydown', () => {
      queueMicrotask(syncFromTabs);
      requestAnimationFrame(syncFromTabs);
    });

    const tabObserver = new MutationObserver(() => {
      syncFromTabs();
    });
    tabsEl.querySelectorAll('wired-tab').forEach((tab) => {
      tabObserver.observe(tab, { attributes: true, attributeFilter: ['class'] });
    });
  }

  // Header Spend-Cap Pill -> My Unlocks & Cap
  const capPill = document.getElementById('header-cap-pill');
  if (capPill) {
    capPill.addEventListener('click', () => {
      playClick();
      navigate('dashboard');
    });
  }

  // SoundFX Toggle Button
  const soundBtn = document.getElementById('sound-toggle-btn');
  if (soundBtn) {
    soundBtn.addEventListener('click', () => {
      const enabled = toggleSound();
      if (enabled) playClick();
      showToast(
        enabled ? 'Vending machine SoundFX enabled.' : 'SoundFX muted.',
        enabled ? 'mint' : 'gold',
        2000
      );
    });
  }

  // Live Worker Status Re-Check Button
  const modeBtn = document.getElementById('mode-toggle-btn');
  if (modeBtn) {
    modeBtn.addEventListener('click', async () => {
      playClick();
      const health = await probeWorkerHealth();
      setWorkerStatus(health);
      if (health.online) {
        showToast(`Live Worker online (:8787) — ${health.tierLabel}`, 'mint');
      } else {
        showToast(
          'Local Worker (:8787) is offline. Run `npx wrangler dev --port 8787` to fetch live CoinGecko data.',
          'coral',
          4500
        );
      }
    });
  }

  // Wallet Button -> Demo USDC Wallet & Top-Up Modal
  const walletBtn = document.getElementById('wallet-btn');
  if (walletBtn) {
    walletBtn.addEventListener('click', () => {
      openWalletModal();
    });
  }

  // Subscribe persistent header to all reactive store changes
  subscribe(() => {
    syncGlobalHeader();
  });

  // Initial render once custom elements are defined (or immediately with fallback)
  syncGlobalHeader();
  renderCurrentView();

  // Probe live Cloudflare Worker health & hydrate KV-stored custom plugins on startup
  probeWorkerHealth().then(async (health) => {
    setWorkerStatus(health);
    syncGlobalHeader();
    if (health.online) {
      try {
        const res = await fetchRemotePlugins();
        if (res?.plugins) {
          const changed = mergeRemotePlugins(res.plugins);
          if (changed && ['explore', 'dashboard', 'home'].includes(getState().currentView)) {
            renderCurrentView();
          }
        }
      } catch (err) {
        console.warn('[payKA KV plugin sync warning]', err);
      }
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
