/**
 * payKA — Reusable UI Components:
 * - Toast Stack
 * - Spend-Cap Guardrail Banner
 * - Wired Element Layout Refresh Helper
 * - 3 Interactive <wired-dialog> Modals:
 *   1. Wallet & Free +$2.00 Demo USDC Top-Up Modal
 *   2. Spend-Cap Confirmation Modal (Approve Once vs Cancel)
 *   3. Raw CoinGecko JSON Citation Inspector Modal
 */

import {
  getState,
  getRemainingDailyCap,
  getPreviousRouteLabel,
  topUpDemoWallet,
  resetDemoWallet,
  setWalletMode,
  setConnectedRealWallet,
  updateRealWalletBalance,
  clearConnectedRealWallet,
} from '../store.js';
import {
  discoverSolanaWallets,
  connectSolanaWallet,
  disconnectSolanaWallet,
  fetchWalletUsdcBalance,
} from '../services/solanaWallet.js';
import {
  playClick,
  playCoinDrop,
  playCopy,
  playGuardrailAlert,
} from './soundFX.js';
import { hydrateSketchIcons } from './roughGraphics.js';

/**
 * Triggers wired-elements SVG border redraws after dynamic DOM mounts/updates.
 */
export function refreshWiredElements(root = document) {
  const redraw = () => {
    const els = root.querySelectorAll(
      'wired-card, wired-button, wired-input, wired-textarea, wired-progress, wired-divider, wired-combo'
    );
    els.forEach((el) => {
      if (typeof el.requestUpdate === 'function') {
        el.requestUpdate();
      }
    });
  };
  requestAnimationFrame(redraw);
  setTimeout(redraw, 80);
}

/**
 * Displays a tactile sliding Toast notification.
 */
export function showToast(message, variant = 'mint', durationMs = 3400) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${variant}`;
  toast.innerHTML = `
    <span>${escapeHtml(message)}</span>
    <button type="button" class="toast-close" aria-label="Dismiss">&times;</button>
  `;

  const removeToast = () => {
    toast.classList.add('exiting');
    setTimeout(() => toast.remove(), 190);
  };

  toast.querySelector('.toast-close').addEventListener('click', removeToast);
  root.appendChild(toast);

  setTimeout(removeToast, durationMs);
}

/**
 * Copies text to clipboard safely with SoundFX and Toast feedback.
 */
export async function copyToClipboard(text, successMessage = 'Copied to clipboard!') {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    playCopy();
    showToast(successMessage, 'mint');
  } catch {
    showToast('Copy failed — please copy manually.', 'coral');
  }
}

/**
 * Renders the reusable Buyer Spend-Cap Guardrail Banner HTML.
 */
export function renderSpendCapBannerHtml() {
  const state = getState();
  const spent = state.guardrails.dailySpent;
  const limit = state.guardrails.dailyLimit;
  const left = getRemainingDailyCap();
  const pct = Math.min(100, Math.round((spent / Math.max(0.01, limit)) * 100));
  const progressClass = pct >= 85 ? 'progress-coral' : pct >= 60 ? 'progress-gold' : '';

  return `
    <wired-card elevation="2" class="spend-cap-banner">
      <div class="card-pad">
        <div class="flex-between flex-wrap" style="margin-bottom: 10px;">
          <div class="flex-row">
            <svg class="sketch-icon" width="20" height="20" viewBox="0 0 20 20" data-sketch-icon="shield"></svg>
            <div>
              <strong>Buyer Spend-Cap Guardrail Active</strong>
              <span class="mono" style="margin-left: 8px; font-size: 12.5px; color: var(--ink-muted);">
                Max $${state.guardrails.perCallCap.toFixed(2)}/call · $${spent.toFixed(2)} / $${limit.toFixed(2)} spent today ($${left.toFixed(2)} left)
              </span>
            </div>
          </div>
          <wired-button class="js-open-guardrails-tab" style="font-size: 12px;">
            Edit Guardrails
          </wired-button>
        </div>
        <wired-progress class="${progressClass}" value="${pct}" min="0" max="100" percentage></wired-progress>
      </div>
    </wired-card>
  `;
}

/**
 * Closes any currently open <wired-dialog> in #modal-root.
 */
export function closeActiveModal() {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;
  const dialog = modalRoot.querySelector('wired-dialog');
  if (dialog) {
    dialog.open = false;
  }
  modalRoot.innerHTML = '';
}

/**
 * Modal 1: Solana Wallet (Phantom / Solflare / Backpack + Wallet Standard) & Sandbox Mode Toggle
 */
export function openWalletModal() {
  playClick();
  const modalRoot = document.getElementById('modal-root');

  const renderModalContent = () => {
    const state = getState();
    const left = getRemainingDailyCap();
    const isReal = state.wallet.mode === 'real';
    const wallets = discoverSolanaWallets();
    const demoAllowedOnServer = Boolean(state.workerAllowDemoSignature);
    const activeNetworkLabel = state.workerSolanaNetwork === 'solana-devnet' ? 'Solana Devnet' : 'Solana Mainnet';

    const realPanelHtml = state.wallet.connectedReal
      ? `
        <div style="padding: 14px; border: 2px solid var(--mint-accent); border-radius: 8px; background: var(--mint-fill);">
          <div class="flex-between flex-wrap" style="margin-bottom: 6px;">
            <span class="badge badge-mint mono">● ${escapeHtml(state.wallet.providerName)} Connected</span>
            <span class="mono" style="font-size: 11.5px; color: var(--mint-accent); font-weight: 700;">${escapeHtml(activeNetworkLabel)} · Live SPL USDC</span>
          </div>
          <div class="flex-between flex-wrap" style="gap: 8px;">
            <code class="mono" style="font-size: 11.5px; font-weight: 700; word-break: break-all;">${escapeHtml(state.wallet.fullAddress)}</code>
            <wired-button id="modal-copy-addr" style="font-size: 11.5px;">Copy</wired-button>
          </div>
        </div>

        <div class="grid-2" style="gap: 12px;">
          <div style="padding: 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--bg-surface);">
            <div style="font-size: 12px; color: var(--ink-muted);">Live Onchain USDC Balance</div>
            <div id="modal-wallet-bal" class="mono" style="font-size: 26px; font-weight: 700;">$${Number(state.wallet.realBalanceUsdc || 0).toFixed(2)}</div>
            <div style="font-size: 11.5px; color: var(--mint-accent); font-weight: 600;">Atomic 95% Seller / 5% payKA</div>
          </div>
          <div style="padding: 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--gold-fill);">
            <div style="font-size: 12px; color: var(--ink-muted);">Daily Guardrail Left</div>
            <div class="mono" style="font-size: 26px; font-weight: 700;">$${left.toFixed(2)}</div>
            <div style="font-size: 11.5px; color: var(--gold-accent); font-weight: 600;">Max $${state.guardrails.perCallCap.toFixed(2)}/call</div>
          </div>
        </div>

        <div class="flex-between flex-wrap" style="gap: 8px;">
          <wired-button id="modal-refresh-bal" style="font-size: 12px;">Refresh Onchain USDC</wired-button>
          <wired-button id="modal-disconnect-wallet" class="btn-coral" style="font-size: 12px;">Disconnect ${escapeHtml(state.wallet.providerName)}</wired-button>
        </div>
      `
      : `
        <div style="padding: 12px 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--bg-canvas);">
          <div style="font-size: 12.5px; font-weight: 700; margin-bottom: 10px;">
            Connect a Solana Wallet (Wallet Standard · ${escapeHtml(activeNetworkLabel)})
          </div>
          <div class="stack-sm">
            ${wallets
              .map(
                (w) => `
              <div class="flex-between flex-wrap" style="padding: 10px 12px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--bg-surface); gap: 8px;">
                <div class="flex-row" style="gap: 10px;">
                  ${w.iconHtml}
                  <div>
                    <strong style="font-size: 13.5px;">${escapeHtml(w.name)}</strong>
                    <div class="mono" style="font-size: 11px; color: var(--ink-muted);">
                      ${w.installed ? `Detected (${w.kind === 'standard' ? 'Wallet Standard' : 'Injected'})` : 'Extension not detected'}
                    </div>
                  </div>
                </div>
                ${
                  w.installed
                    ? `<wired-button class="btn-mint js-connect-sol-wallet" data-wallet-id="${escapeHtml(w.id)}" style="font-size: 12px;">Connect</wired-button>`
                    : `<a href="${escapeHtml(w.installUrl)}" target="_blank" rel="noopener noreferrer" class="mono" style="font-size: 12px; font-weight: 700; color: var(--mint-accent); text-decoration: underline;">Install ↗</a>`
                }
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `;

    const sandboxPanelHtml = `
      ${
        !demoAllowedOnServer
          ? `
        <div style="padding: 11px 14px; border: 2px solid var(--coral-accent); border-radius: 8px; background: var(--coral-fill); font-size: 12.5px;">
          <strong style="color: var(--coral-accent);">Production Server Locked (ALLOW_DEMO_SIGNATURE=false):</strong>
          Demo signatures (<code>demo_tx_*</code>) are rejected on this live Worker. Switch to <strong>Real Solana Wallet</strong> above to settle live SPL USDC, or run locally with <code>ALLOW_DEMO_SIGNATURE=true</code> in <code>.dev.vars</code>.
        </div>
      `
          : `
        <div style="padding: 11px 14px; border: 2px solid var(--mint-accent); border-radius: 8px; background: var(--mint-fill); font-size: 12.5px;">
          <strong style="color: var(--mint-accent);">Local Sandbox Bypass Enabled:</strong>
          Connected Worker allows <code>demo_tx_*</code> signatures for local CoinGecko testing without funded USDC.
        </div>
      `
      }

      <div style="padding: 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--bg-canvas);">
        <div style="font-size: 12px; color: var(--ink-muted); margin-bottom: 4px;">Sandbox Demo Address</div>
        <div class="flex-between flex-wrap">
          <code class="mono" style="font-size: 12px; font-weight: 700; word-break: break-all;">${escapeHtml(state.wallet.fullAddress)}</code>
          <wired-button id="modal-copy-addr" style="font-size: 11.5px;">Copy</wired-button>
        </div>
      </div>

      <div class="grid-2" style="gap: 12px;">
        <div style="padding: 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--mint-fill);">
          <div style="font-size: 12px; color: var(--ink-muted);">Demo USDC Balance</div>
          <div id="modal-wallet-bal" class="mono" style="font-size: 26px; font-weight: 700;">$${state.wallet.balanceUsdc.toFixed(2)}</div>
          <div style="font-size: 11.5px; color: var(--mint-accent); font-weight: 600;">Local Sandbox Only</div>
        </div>
        <div style="padding: 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--gold-fill);">
          <div style="font-size: 12px; color: var(--ink-muted);">Daily Guardrail Left</div>
          <div class="mono" style="font-size: 26px; font-weight: 700;">$${left.toFixed(2)}</div>
          <div style="font-size: 11.5px; color: var(--gold-accent); font-weight: 600;">Max $${state.guardrails.perCallCap.toFixed(2)}/call</div>
        </div>
      </div>
    `;

    modalRoot.innerHTML = `
      <wired-dialog id="wallet-dialog" open>
        <div class="modal-content">
          <div class="modal-header">
            <div class="flex-row">
              <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="coin"></svg>
              <h3 class="modal-title">Solana x402 Wallet</h3>
            </div>
            <span class="badge ${demoAllowedOnServer ? 'badge-gold' : 'badge-mint'} mono">
              ${demoAllowedOnServer ? 'Dev Bypass Open' : 'Strict Production'}
            </span>
          </div>

          <div class="stack-md">
            <div class="flex-row flex-wrap" style="gap: 8px;">
              <wired-button id="modal-mode-real" class="${isReal ? 'btn-mint' : ''}" elevation="${isReal ? '2' : '1'}" style="font-size: 12px;">
                ⚡ Real Solana Wallet (${escapeHtml(activeNetworkLabel)})
              </wired-button>
              <wired-button id="modal-mode-sandbox" class="${!isReal ? 'btn-gold' : ''}" elevation="${!isReal ? '2' : '1'}" style="font-size: 12px;">
                🧪 Sandbox / Demo Mode
              </wired-button>
            </div>

            ${isReal ? realPanelHtml : sandboxPanelHtml}

            <p style="font-size: 12.5px; color: var(--ink-muted); margin: 0;">
              <strong>Hardened Non-Custodial Split:</strong> Every <code>HTTP 402</code> unlock signs a single atomic 2-instruction SPL USDC transfer (<strong>95%</strong> direct to seller ATA + <strong>5%</strong> payKA fee), verified onchain with 5-minute freshness and Cloudflare KV replay protection.
            </p>
          </div>

          <div class="modal-footer flex-between flex-wrap">
            ${
              !isReal
                ? `<wired-button id="modal-reset-demo" style="font-size: 12px;">Reset to $2.00</wired-button>`
                : `<span class="mono" style="font-size: 11.5px; color: var(--ink-muted);">Zero custody · Single-use tx sig</span>`
            }
            <div class="flex-row">
              <wired-button id="modal-close-wallet">Close</wired-button>
              ${
                !isReal
                  ? `<wired-button id="modal-topup-usdc" class="btn-mint" elevation="2">+ $2.00 Demo USDC</wired-button>`
                  : ''
              }
            </div>
          </div>
        </div>
      </wired-dialog>
    `;

    hydrateSketchIcons(modalRoot);
    refreshWiredElements(modalRoot);

    modalRoot.querySelector('#modal-mode-real')?.addEventListener('click', () => {
      playClick();
      setWalletMode('real');
      renderModalContent();
    });

    modalRoot.querySelector('#modal-mode-sandbox')?.addEventListener('click', () => {
      playClick();
      setWalletMode('sandbox');
      renderModalContent();
    });

    modalRoot.querySelectorAll('.js-connect-sol-wallet').forEach((btn) => {
      btn.addEventListener('click', async () => {
        playClick();
        const walletId = btn.dataset.walletId;
        btn.setAttribute('disabled', 'true');
        btn.textContent = 'Connecting...';
        try {
          const connected = await connectSolanaWallet(walletId);
          let liveBal = 0;
          try {
            const st = getState();
            liveBal = await fetchWalletUsdcBalance(
              st.workerBaseUrl,
              connected.fullAddress,
              st.workerUsdcMint
            );
          } catch (balErr) {
            console.warn('[payKA balance lookup warning]', balErr);
          }
          setConnectedRealWallet({ ...connected, balanceUsdc: liveBal });
          playCoinDrop();
          showToast(
            `Connected ${connected.providerName} (${connected.shortAddress}) · $${liveBal.toFixed(2)} USDC`,
            'mint'
          );
          renderModalContent();
        } catch (err) {
          playGuardrailAlert();
          showToast(err instanceof Error ? err.message : 'Wallet connection canceled.', 'coral', 4500);
          renderModalContent();
        }
      });
    });

    modalRoot.querySelector('#modal-refresh-bal')?.addEventListener('click', async () => {
      playClick();
      const st = getState();
      try {
        const bal = await fetchWalletUsdcBalance(
          st.workerBaseUrl,
          st.wallet.fullAddress,
          st.workerUsdcMint
        );
        updateRealWalletBalance(bal);
        showToast(`Refreshed onchain balance: $${bal.toFixed(2)} USDC`, 'mint');
        renderModalContent();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to refresh USDC balance.', 'coral');
      }
    });

    modalRoot.querySelector('#modal-disconnect-wallet')?.addEventListener('click', async () => {
      playClick();
      await disconnectSolanaWallet();
      clearConnectedRealWallet();
      showToast('Disconnected Solana wallet.', 'gold');
      renderModalContent();
    });

    modalRoot.querySelector('#modal-copy-addr')?.addEventListener('click', () => {
      copyToClipboard(getState().wallet.fullAddress, 'Solana wallet address copied!');
    });

    modalRoot.querySelector('#modal-topup-usdc')?.addEventListener('click', () => {
      topUpDemoWallet(2.0);
      playCoinDrop();
      showToast('Added +$2.00 Demo USDC to sandbox wallet!', 'mint');
      const balEl = modalRoot.querySelector('#modal-wallet-bal');
      if (balEl) balEl.textContent = `$${getState().wallet.balanceUsdc.toFixed(2)}`;
    });

    modalRoot.querySelector('#modal-reset-demo')?.addEventListener('click', () => {
      playClick();
      resetDemoWallet();
      showToast('Sandbox wallet reset to $2.00 USDC.', 'gold');
      closeActiveModal();
    });

    modalRoot.querySelector('#modal-close-wallet')?.addEventListener('click', () => {
      playClick();
      closeActiveModal();
    });
  };

  renderModalContent();
}

/**
 * Modal 2: Spend-Cap Confirmation Modal (Approve Once vs. Cancel)
 */
export function openSpendCapModal({ tool, reasonMessage, onApproveOnce, onCancel }) {
  playGuardrailAlert();
  const modalRoot = document.getElementById('modal-root');
  const state = getState();

  modalRoot.innerHTML = `
    <wired-dialog id="spend-cap-dialog" open>
      <div class="modal-content">
        <div class="modal-header">
          <div class="flex-row">
            <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="warning" data-icon-color="#D97706"></svg>
            <h3 class="modal-title">Spend-Cap Guardrail Triggered</h3>
          </div>
          <span class="badge badge-gold mono">Protection Active</span>
        </div>

        <div class="stack-md">
          <div style="padding: 14px; border: 2px solid var(--gold-accent); border-radius: 8px; background: var(--gold-fill);">
            <div style="font-weight: 700; margin-bottom: 4px;">
              ${escapeHtml(tool.name)} costs <span class="mono">$${Number(tool.priceUsdc).toFixed(2)} USDC</span>
            </div>
            <div style="font-size: 13.5px; color: var(--ink-primary);">
              ${escapeHtml(reasonMessage)}
            </div>
          </div>

          <div class="split-breakdown-box">
            <div class="flex-between" style="font-size: 13px; margin-bottom: 6px;">
              <span>Your per-call spend cap</span>
              <strong class="mono">$${state.guardrails.perCallCap.toFixed(2)} USDC</strong>
            </div>
            <div class="flex-between" style="font-size: 13px; margin-bottom: 6px;">
              <span>Requested x402 charge</span>
              <strong class="mono" style="color: var(--coral-accent);">$${Number(tool.priceUsdc).toFixed(2)} USDC</strong>
            </div>
            <div class="flex-between" style="font-size: 13px;">
              <span>Direct 95% Seller Settlement</span>
              <strong class="mono">${escapeHtml(tool.sellerWallet || state.workerTreasuryWalletShort || '7xKX...gAsU')} ($${(tool.priceUsdc * 0.95).toFixed(4)})</strong>
            </div>
          </div>

          <p style="font-size: 13px; color: var(--ink-muted); margin: 0;">
            Approve this single call without raising your permanent spend cap, or cancel to stay protected.
          </p>
        </div>

        <div class="modal-footer">
          <wired-button id="cap-modal-cancel">Cancel</wired-button>
          <wired-button id="cap-modal-approve" class="btn-gold" elevation="2">
            Approve Once ($${Number(tool.priceUsdc).toFixed(2)} USDC)
          </wired-button>
        </div>
      </div>
    </wired-dialog>
  `;

  hydrateSketchIcons(modalRoot);
  refreshWiredElements(modalRoot);

  modalRoot.querySelector('#cap-modal-cancel').addEventListener('click', () => {
    playClick();
    closeActiveModal();
    showToast('Blocked by Spend-Cap Guardrail — $0.00 charged.', 'gold');
    if (onCancel) onCancel();
  });

  modalRoot.querySelector('#cap-modal-approve').addEventListener('click', () => {
    playClick();
    closeActiveModal();
    if (onApproveOnce) onApproveOnce();
  });
}

/**
 * Modal 3: Raw CoinGecko JSON Citation Inspector Modal
 */
export function openCitationModal(metric) {
  playClick();
  const modalRoot = document.getElementById('modal-root');
  const { citation } = metric;
  const formattedJson = JSON.stringify(citation.rawJson, null, 2);

  modalRoot.innerHTML = `
    <wired-dialog id="citation-dialog" open>
      <div class="modal-content" style="width: min(640px, 92vw);">
        <div class="modal-header">
          <div class="flex-row">
            <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="chart" data-icon-color="#0D9488"></svg>
            <h3 class="modal-title">CoinGecko Source Citation</h3>
          </div>
          <span class="badge badge-mint mono">100% Grounded</span>
        </div>

        <div class="stack-md">
          <div>
            <div style="font-size: 12px; font-weight: 700; color: var(--ink-muted); margin-bottom: 4px;">
              METRIC VERIFIED: ${escapeHtml(metric.label)} (${escapeHtml(metric.value)})
            </div>
            <div class="endpoint-chip" style="word-break: break-all;">
              <strong>${escapeHtml(citation.method)}</strong> ${escapeHtml(citation.endpoint)}
            </div>
          </div>

          <div class="flex-between" style="font-size: 12px; color: var(--ink-muted);">
            <span>Fetched UTC: <strong class="mono">${escapeHtml(citation.timestamp)}</strong></span>
            <span>Provider: <strong>CoinGecko Analyst API v3</strong></span>
          </div>

          <pre class="code-block" style="max-height: 290px;">${escapeHtml(formattedJson)}</pre>
        </div>

        <div class="modal-footer">
          <wired-button id="cite-copy-json">Copy Raw JSON</wired-button>
          <wired-button id="cite-close" class="btn-mint">Done</wired-button>
        </div>
      </div>
    </wired-dialog>
  `;

  hydrateSketchIcons(modalRoot);
  refreshWiredElements(modalRoot);

  modalRoot.querySelector('#cite-copy-json').addEventListener('click', () => {
    copyToClipboard(formattedJson, 'Raw CoinGecko JSON citation copied!');
  });

  modalRoot.querySelector('#cite-close').addEventListener('click', () => {
    playClick();
    closeActiveModal();
  });
}

/**
 * Renders a consistent history-aware Back button for all inside pages.
 */
export function renderBackBarHtml(rightSlotHtml = '') {
  const prevLabel = getPreviousRouteLabel();
  return `
    <div class="breadcrumb-bar">
      <wired-button class="js-nav-back" style="font-size: 12.5px;">
        ← Back to ${escapeHtml(prevLabel)}
      </wired-button>
      ${rightSlotHtml ? `<div class="flex-row flex-wrap">${rightSlotHtml}</div>` : ''}
    </div>
  `;
}

/**
 * Binds click handler for the history-aware Back button.
 */
export function bindBackButton(container, goBack) {
  const btn = container.querySelector('.js-nav-back');
  if (btn && typeof goBack === 'function') {
    btn.addEventListener('click', () => {
      playClick();
      goBack();
    });
  }
}

/**
 * Builds a clean, zero-emoji X (Twitter) composer URL pointing to the live /blink/:slug
 * OpenGraph + Solana Blink landing page.
 */
export function buildXShareIntentUrl({
  baseUrl,
  slug = 'sol-rug-check',
  title = 'Solana Token Rug Check',
  priceUsdc = 0.25,
  mint = '',
  reportSummary = '',
} = {}) {
  const origin = (baseUrl || getState().workerBaseUrl || window.location.origin).replace(/\/+$/, '');
  const cleanSlug = !slug || slug === 'my-endpoint' || slug === 'rug-check' ? 'sol-rug-check' : slug;
  const shareUrl = `${origin}/blink/${encodeURIComponent(cleanSlug)}${
    mint ? `?mint=${encodeURIComponent(mint)}` : ''
  }`;
  const text = reportSummary
    ? `${reportSummary} — verified live via CoinGecko Analyst API on payKA x402:`
    : `${title} on payKA — $${Number(priceUsdc || 0.25).toFixed(2)} USDC per verified CoinGecko check (zero subscriptions, 95% direct to creator via Solana x402):`;
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(shareUrl)}`;
}

/**
 * Reusable "Plug & Play: Connect Your App, Agent, or Feed in 30 Seconds" <wired-card>
 * Used in both Seller Studio and Protocol Inspector.
 */
export function renderPlugAndPlayHtml({ slug = 'sol-rug-check', mint = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' } = {}) {
  const state = getState();
  const baseUrl = state.workerBaseUrl || 'http://localhost:8787';
  const capVal = state.guardrails.perCallCap.toFixed(2);
  const actionSlug =
    !slug || slug === 'my-endpoint' || slug === 'rug-check' ? 'sol-rug-check' : slug;
  const endpointPath =
    actionSlug === 'sol-rug-check'
      ? '/api/v1/rug-check'
      : actionSlug === 'why-did-it-move'
      ? '/api/v1/why-moved'
      : actionSlug === 'pre-trade-swap-guard'
      ? '/api/v1/swap-guard'
      : `/api/v1/run/${actionSlug}`;

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        payka: {
          transport: 'streamable-http',
          url: `${baseUrl}/mcp`,
          headers: {
            'X-Wallet-Spend-Cap': capVal,
            'PAYMENT-SIGNATURE': 'demo_tx_mcp_agent_001',
          },
        },
      },
    },
    null,
    2
  );

  const curlSnippet = `# Step 1: Request without payment -> receives HTTP 402 + PAYMENT-REQUIRED header
curl -i "${baseUrl}${endpointPath}?mint=${mint}"

# Step 2: Retry with Solana tx signature (or demo_tx_* locally) -> HTTP 200 OK live CoinGecko JSON
curl -s "${baseUrl}${endpointPath}?mint=${mint}" \\
  -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report | {safety_score, risk_label, provider, token}'

# JS fetch() 402 -> 200 one-liner
const res = await fetch("${baseUrl}${endpointPath}?mint=${mint}", {
  headers: { "PAYMENT-SIGNATURE": "demo_tx_judge_test" }
});
const { report } = await res.json();`;

  const xShareCardUrl = `${baseUrl}/blink/${actionSlug}?mint=${mint}`;
  const blinkUrl = `solana-action:${baseUrl}/api/actions/${actionSlug}`;
  const dialToUrl = `https://dial.to/?action=${encodeURIComponent(blinkUrl)}`;
  const xIntentUrl = buildXShareIntentUrl({
    baseUrl,
    slug: actionSlug,
    title: 'payKA Onchain Intelligence Check',
    priceUsdc: 0.25,
    mint,
  });
  const blinkSnippet = `# X (Twitter) Share Card + Auto-Unfurling Blink URL (paste directly into any X post)
${xShareCardUrl}

# Direct Solana Action / Blink URL (Phantom, Backpack, Solflare, Discord)
${blinkUrl}

# Shareable dial.to Blink Inspector Link
${dialToUrl}

# Test live Action metadata & POST response
curl -s "${baseUrl}/api/actions/${actionSlug}"
curl -s -X POST "${baseUrl}/api/actions/${actionSlug}?mint=${mint}" \\
  -H "Content-Type: application/json" \\
  -d '{"account":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"}'`;

  return `
    <wired-card elevation="2" class="js-plug-play-card" style="margin-top: 28px;">
      <div class="card-pad-lg">
        <div class="flex-between flex-wrap" style="margin-bottom: 14px;">
          <div class="flex-row">
            <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="bolt"></svg>
            <div>
              <h2 style="font-size: 30px; margin: 0;">Plug &amp; Play: Connect Your App, Agent, or X Feed in 30 Seconds</h2>
              <div style="font-size: 13px; color: var(--ink-muted);">
                Ready-to-paste snippets wired to <code class="mono">${escapeHtml(baseUrl)}</code> (${
    state.workerOnline ? 'Worker Online' : 'Start Worker via npm run dev:worker'
  })
              </div>
            </div>
          </div>
          <span class="badge ${state.workerOnline ? 'badge-mint' : 'badge-gold'} mono">
            ${state.workerOnline ? '● Live Unified Worker' : '○ Worker Offline'}
          </span>
        </div>

        <div class="plug-play-tabs">
          <button type="button" class="pill-btn active js-pp-tab" data-pp-tab="mcp">
            1. AI Agents (Claude / Cursor MCP)
          </button>
          <button type="button" class="pill-btn js-pp-tab" data-pp-tab="curl">
            2. Developers (cURL / fetch HTTP 402)
          </button>
          <button type="button" class="pill-btn js-pp-tab" data-pp-tab="blink">
            3. X / Blinks (Share Card &amp; dial.to)
          </button>
        </div>

        <!-- Tab 1: MCP Config -->
        <div class="plug-play-panel js-pp-panel" data-pp-panel="mcp">
          <div class="flex-between flex-wrap" style="margin-bottom: 10px;">
            <span style="font-size: 13px; font-weight: 700;">
              Paste into <code>claude_desktop_config.json</code> or Cursor MCP settings (exposes all 6 built-in CoinGecko tools + KV plugins):
            </span>
            <wired-button class="js-pp-copy btn-mint" data-pp-copy="mcp" style="font-size: 12px;">
              Copy MCP JSON
            </wired-button>
          </div>
          <pre class="code-block js-pp-code-mcp">${escapeHtml(mcpSnippet)}</pre>
        </div>

        <!-- Tab 2: cURL / fetch HTTP 402 -->
        <div class="plug-play-panel js-pp-panel" data-pp-panel="curl" style="display: none;">
          <div class="flex-between flex-wrap" style="margin-bottom: 10px;">
            <span style="font-size: 13px; font-weight: 700;">
              2-step <code>HTTP 402 Payment Required</code> → <code>PAYMENT-SIGNATURE</code> → <code>HTTP 200 OK</code> live CoinGecko flow:
            </span>
            <wired-button class="js-pp-copy btn-gold" data-pp-copy="curl" style="font-size: 12px;">
              Copy cURL &amp; fetch
            </wired-button>
          </div>
          <pre class="code-block js-pp-code-curl">${escapeHtml(curlSnippet)}</pre>
        </div>

        <!-- Tab 3: X Card & Solana Blink URL -->
        <div class="plug-play-panel js-pp-panel" data-pp-panel="blink" style="display: none;">
          <div class="flex-between flex-wrap" style="margin-bottom: 10px; gap: 8px;">
            <span style="font-size: 13px; font-weight: 700;">
              X Summary Large Image Card + Solana Actions v2.2 Blink at <code>/blink/${escapeHtml(actionSlug)}</code> (95% direct seller payout):
            </span>
            <div class="flex-row flex-wrap" style="gap: 8px;">
              <wired-button class="js-pp-share-x btn-ink" data-x-url="${escapeHtml(xIntentUrl)}" style="font-size: 12px;">
                Post on X
              </wired-button>
              <wired-button class="js-pp-copy btn-mint" data-pp-copy="blink" style="font-size: 12px;">
                Copy X &amp; Blink Links
              </wired-button>
            </div>
          </div>
          <pre class="code-block js-pp-code-blink">${escapeHtml(blinkSnippet)}</pre>
        </div>
      </div>
    </wired-card>
  `;
}

/**
 * Binds tab switching and [Copy] buttons inside any rendered Plug & Play card.
 */
export function bindPlugAndPlay(container) {
  const card = container.querySelector('.js-plug-play-card');
  if (!card) return;

  const tabs = card.querySelectorAll('.js-pp-tab');
  const panels = card.querySelectorAll('.js-pp-panel');

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      const target = btn.getAttribute('data-pp-tab');
      tabs.forEach((t) => t.classList.toggle('active', t === btn));
      panels.forEach((p) => {
        p.style.display = p.getAttribute('data-pp-panel') === target ? 'block' : 'none';
      });
      refreshWiredElements(card);
    });
  });

  const labelMap = {
    mcp: 'MCP server config JSON copied!',
    curl: 'cURL & fetch HTTP 402 flow copied!',
    blink: 'X Share Card & Solana Blink links copied!',
  };

  card.querySelectorAll('.js-pp-copy').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-pp-copy');
      const codeEl = card.querySelector(`.js-pp-code-${key}`);
      if (codeEl) {
        copyToClipboard(codeEl.textContent || '', labelMap[key] || 'Copied!');
      }
    });
  });

  card.querySelectorAll('.js-pp-share-x').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      const url = btn.getAttribute('data-x-url');
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    });
  });
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
