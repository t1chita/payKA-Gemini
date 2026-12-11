/**
 * payKA — My Unlocks & Cap Dashboard View
 * Left: Buyer Spend-Cap Guardrail controls + Unlocked Receipt History ([View Report])
 * Right: Seller Non-Custodial USDC Earnings (live session earnings settled directly to creator wallet)
 *        + Active Seller Endpoints ([Pause/Resume], [Copy Blink], [Open payka.link Gate])
 */

import {
  getState,
  getRemainingDailyCap,
  updateGuardrails,
  toggleSellerToolPause,
  getToolById,
} from '../store.js';
import { patchRemotePlugin } from '../services/paymentService.js';
import { signPlainMessage } from '../services/solanaWallet.js';
import { hydrateSketchIcons } from '../ui/roughGraphics.js';
import { clearAnnotations } from '../ui/annotations.js';
import { playClick, playUnlockSuccess, playGuardrailAlert } from '../ui/soundFX.js';
import {
  renderBackBarHtml,
  bindBackButton,
  buildXShareIntentUrl,
  openWalletModal,
  refreshWiredElements,
  showToast,
  copyToClipboard,
  escapeHtml,
} from '../ui/components.js';

export function renderDashboardView(container, navigate, goBack) {
  clearAnnotations();
  const state = getState();
  const remaining = getRemainingDailyCap();
  const connectedPubkey = state.wallet.connectedReal ? state.wallet.fullAddress : '';
  // P0-2: Scope seller endpoints strictly to plugins owned by the connected Solana creator wallet
  const sellerTools = connectedPubkey
    ? state.tools.filter(
        (t) =>
          t.isCustomSellerTool &&
          (t.ownerWallet === connectedPubkey || t.payoutWallet === connectedPubkey)
      )
    : [];

  container.innerHTML = `
    <div class="view-enter">
      ${renderBackBarHtml()}

      <div class="view-header">
        <div>
          <h1 class="view-title">My Unlocks, Spend Caps &amp; Seller Payouts</h1>
          <p class="view-subtitle">
            Manage your buyer guardrail limits, revisit unlocked CoinGecko receipts, and monitor non-custodial USDC settled directly to your Solana wallet.
          </p>
        </div>
        <wired-button id="dash-new-endpoint-btn" class="btn-gold" elevation="2">
          + Create Seller Endpoint
        </wired-button>
      </div>

      <div class="grid-2">
        <!-- LEFT COLUMN: Buyer Spend-Cap Guardrails & Unlock Receipts -->
        <div class="stack-lg">
          <wired-card elevation="2">
            <div class="card-pad-lg stack-md">
              <div class="flex-between">
                <div class="flex-row">
                  <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="shield"></svg>
                  <h2 style="font-size: 28px; margin: 0;">Buyer Spend-Cap Guardrails</h2>
                </div>
                <span class="badge badge-mint mono">$${remaining.toFixed(2)} left today</span>
              </div>

              <p style="font-size: 13.5px; color: var(--ink-muted); margin: 0;">
                Hard safety rails for both manual clicks and autonomous MCP agents. Any tool above your per-call cap triggers an explicit confirmation modal.
              </p>

              <div class="grid-2" style="gap: 14px;">
                <div class="form-field">
                  <label class="form-label">Per-Call Max Cap (USDC)</label>
                  <wired-input id="cap-per-call-input" class="mono-input" type="number" step="0.05" min="0.05" max="10" value="${state.guardrails.perCallCap.toFixed(2)}"></wired-input>
                </div>
                <div class="form-field">
                  <label class="form-label">Daily Budget Limit (USDC)</label>
                  <wired-input id="cap-daily-input" class="mono-input" type="number" step="0.25" min="0.25" max="100" value="${state.guardrails.dailyLimit.toFixed(2)}"></wired-input>
                </div>
              </div>

              <div class="flex-between flex-wrap">
                <span class="mono" style="font-size: 12px; color: var(--ink-muted);">
                  Spent today: $${state.guardrails.dailySpent.toFixed(2)} / $${state.guardrails.dailyLimit.toFixed(2)} USDC
                </span>
                <wired-button id="save-guardrails-btn" class="btn-mint" elevation="2">
                  Save Guardrails
                </wired-button>
              </div>
            </div>
          </wired-card>

          <!-- Buyer Unlock Receipt History -->
          <wired-card elevation="2">
            <div class="card-pad-lg stack-md">
              <div class="flex-between">
                <h2 style="font-size: 28px; margin: 0;">Unlocked Receipts (${state.receipts.length})</h2>
                <span class="badge mono">HTTP 200 OK Archive</span>
              </div>

              ${
                state.receipts.length === 0
                  ? `<p style="color: var(--ink-muted);">No reports unlocked yet. Try dropping $0.25 USDC on Home or Explore Tools.</p>`
                  : `
                <div class="stack-sm">
                  ${state.receipts
                    .map(
                      (r) => `
                    <div class="receipt-item">
                      <div class="flex-between flex-wrap" style="margin-bottom: 6px;">
                        <div>
                          <strong>${escapeHtml(r.toolName)}</strong>
                          <span class="badge badge-mint mono" style="margin-left: 6px;">${escapeHtml(r.tokenSymbol)} · ${r.safetyScore}/100</span>
                        </div>
                        <span class="mono" style="font-weight: 700;">-$${Number(r.amountUsdc).toFixed(2)} USDC</span>
                      </div>
                      <div class="flex-between flex-wrap" style="font-size: 12px; color: var(--ink-muted);">
                        <span class="mono">
                          Tx: <a href="${escapeHtml(r.solscanUrl)}" target="_blank" rel="noopener">${escapeHtml(r.signature)} ↗</a>
                        </span>
                        <wired-button class="js-view-receipt" data-receipt-id="${r.id}" style="font-size: 11.5px;">
                          View Report
                        </wired-button>
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              `
              }
            </div>
          </wired-card>
        </div>

        <!-- RIGHT COLUMN: Seller Non-Custodial Earnings & Active Endpoints -->
        <div class="stack-lg">
          <wired-card elevation="2" class="card-gold">
            <div class="card-pad-lg stack-md">
              <div class="flex-between flex-wrap">
                <div class="flex-row">
                  <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="coin"></svg>
                  <h2 style="font-size: 28px; margin: 0;">Seller Non-Custodial Earnings</h2>
                </div>
                <span class="badge badge-ink mono">95% Direct Split</span>
              </div>

              <div class="flex-between flex-wrap" style="background: #FFFFFF; border: 2px solid var(--border-ink); border-radius: 8px; padding: 16px;">
                <div>
                  <div style="font-size: 12px; color: var(--ink-muted); font-weight: 700;">TOTAL DIRECT USDC SETTLED</div>
                  <div class="mono" style="font-size: 34px; font-weight: 700; color: var(--mint-accent);">
                    $${state.seller.earningsUsdc.toFixed(2)} USDC
                  </div>
                </div>
                <div style="text-align: right;">
                  <div class="mono" style="font-size: 18px; font-weight: 700;">${state.seller.totalPaidCalls} paid calls</div>
                  <div style="font-size: 12px; color: var(--ink-muted);">$0.00 held by payKA</div>
                </div>
              </div>

              <div style="font-size: 13px;">
                Settled directly to <strong class="mono">${escapeHtml(state.seller.payoutWallet)}</strong> ·
                <a href="${escapeHtml(state.seller.solscanPayoutsUrl)}" target="_blank" rel="noopener">
                  View Payouts on Solscan ↗
                </a>
              </div>
            </div>
          </wired-card>

          <!-- Active Seller Endpoints -->
          <wired-card elevation="2">
            <div class="card-pad-lg stack-md">
              <div class="flex-between">
                <h2 style="font-size: 28px; margin: 0;">Active Seller Endpoints (${sellerTools.length})</h2>
                <span class="badge badge-mint mono">Live x402</span>
              </div>

              <div class="stack-sm">
                ${
                  !connectedPubkey
                    ? `
                  <div style="padding: 14px; border: 2px dashed var(--border-ink); border-radius: 8px; background: var(--bg-canvas); text-align: center;">
                    <div style="font-weight: 700; margin-bottom: 4px;">Connect Your Creator Solana Wallet</div>
                    <div style="font-size: 12.5px; color: var(--ink-muted); margin-bottom: 10px;">
                      Seller endpoint controls require Ed25519 wallet ownership verification so only you can pause or resume your published tools.
                    </div>
                    <wired-button id="dash-connect-seller-wallet" class="btn-gold" style="font-size: 12px;">
                      Connect Solana Wallet
                    </wired-button>
                  </div>
                `
                    : sellerTools.length === 0
                    ? `
                  <div style="padding: 14px; border: 2px dashed var(--border-ink); border-radius: 8px; background: var(--bg-canvas); text-align: center;">
                    <div style="font-weight: 700; margin-bottom: 4px;">No Seller Endpoints Owned by ${escapeHtml(state.wallet.address)}</div>
                    <div style="font-size: 12.5px; color: var(--ink-muted);">
                      Publish a custom CoinGecko endpoint in Seller Studio using this wallet to manage it here.
                    </div>
                  </div>
                `
                    : sellerTools
                  .map(
                    (tool) => `
                  <div class="seller-endpoint-item ${tool.paused ? 'is-paused' : ''}">
                    <div class="flex-between flex-wrap" style="margin-bottom: 6px;">
                      <div>
                        <strong>${escapeHtml(tool.name)}</strong>
                        <span class="badge ${tool.paused ? 'badge-gold' : 'badge-mint'} mono" style="margin-left: 6px;">
                          ${tool.paused ? 'Paused' : 'Active'}
                        </span>
                      </div>
                      <span class="price-tag" style="font-size: 12px;">$${tool.priceUsdc.toFixed(2)} USDC</span>
                    </div>

                    <div class="mono" style="font-size: 11.5px; color: var(--ink-muted); margin-bottom: 10px;">
                      /blink/${escapeHtml(tool.slug)} · ${tool.callsCount} calls · 95% → ${escapeHtml(tool.sellerWallet)}
                    </div>

                    <div class="flex-row flex-wrap" style="gap: 8px;">
                      <wired-button class="js-toggle-pause" data-tool-id="${tool.id}" style="font-size: 11.5px;">
                        ${tool.paused ? 'Resume (Sign)' : 'Pause (Sign)'}
                      </wired-button>
                      <wired-button class="js-copy-blink" data-slug="${escapeHtml(tool.slug)}" style="font-size: 11.5px;">
                        Copy Blink
                      </wired-button>
                      <wired-button class="js-share-x-endpoint btn-ink" data-tool-id="${tool.id}" style="font-size: 11.5px;">
                        Post on X
                      </wired-button>
                      <wired-button class="js-open-gate btn-mint" data-tool-id="${tool.id}" style="font-size: 11.5px;">
                        Open Gate
                      </wired-button>
                    </div>
                  </div>
                `
                  )
                  .join('')
                }
              </div>
            </div>
          </wired-card>
        </div>
      </div>
    </div>
  `;

  hydrateSketchIcons(container);
  refreshWiredElements(container);
  bindBackButton(container, goBack);

  container.querySelector('#dash-new-endpoint-btn').addEventListener('click', () => {
    playClick();
    navigate('seller-studio');
  });

  // Save Spend-Cap Guardrails
  container.querySelector('#save-guardrails-btn').addEventListener('click', () => {
    const perCall = Number(container.querySelector('#cap-per-call-input')?.value);
    const daily = Number(container.querySelector('#cap-daily-input')?.value);

    if (Number.isNaN(perCall) || Number.isNaN(daily) || perCall < 0.05 || daily < perCall) {
      playGuardrailAlert();
      showToast('Daily limit must be greater than or equal to per-call cap (min $0.05).', 'coral');
      return;
    }

    updateGuardrails(perCall, daily);
    playUnlockSuccess();
    showToast(`Guardrails updated: Max $${perCall.toFixed(2)}/call · $${daily.toFixed(2)} daily limit.`, 'mint');
    renderDashboardView(container, navigate, goBack);
  });

  // View Receipt -> opens the stored live CoinGecko report in Tool Detail
  container.querySelectorAll('.js-view-receipt').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      const rcptId = btn.getAttribute('data-receipt-id');
      const receipt = getState().receipts.find((r) => r.id === rcptId);
      if (!receipt || !receipt.report) return;
      const tool = getToolById(receipt.toolId);
      navigate('tool-detail', {
        toolId: tool.id,
        mint: receipt.mint,
        report: receipt.report,
        settlement: receipt.settlement || null,
      });
    });
  });

  const connectSellerBtn = container.querySelector('#dash-connect-seller-wallet');
  if (connectSellerBtn) {
    connectSellerBtn.addEventListener('click', () => {
      playClick();
      openWalletModal();
    });
  }

  // Pause / Resume seller endpoint (Ed25519 owner signature required — P0-2)
  container.querySelectorAll('.js-toggle-pause').forEach((btn) => {
    btn.addEventListener('click', async () => {
      playClick();
      const toolId = btn.getAttribute('data-tool-id');
      const tool = getToolById(toolId);
      if (!tool || !tool.isCustomSellerTool) return;

      const curState = getState();
      if (!curState.wallet.connectedReal || !curState.wallet.fullAddress) {
        playGuardrailAlert();
        showToast('Connect your creator Solana wallet to sign this change.', 'gold');
        openWalletModal();
        return;
      }

      const nextPaused = !tool.paused;
      const timestamp = Date.now();
      const canonicalMsg = `payKA-plugin-patch:${tool.slug}:${String(nextPaused)}:${String(timestamp)}`;
      try {
        const signature = await signPlainMessage(canonicalMsg);
        await patchRemotePlugin(tool.slug, {
          paused: nextPaused,
          signer: curState.wallet.fullAddress,
          timestamp,
          signature,
        });
        toggleSellerToolPause(toolId);
        playUnlockSuccess();
        showToast(
          `"${tool.name}" is now ${nextPaused ? 'PAUSED' : 'ACTIVE'} (Ed25519 verified).`,
          nextPaused ? 'gold' : 'mint'
        );
        renderDashboardView(container, navigate, goBack);
      } catch (err) {
        playGuardrailAlert();
        showToast(err.message || 'Could not update endpoint.', 'coral');
      }
    });
  });

  // Copy X Share Card & Blink link (wired to live Worker /blink/:slug)
  container.querySelectorAll('.js-copy-blink').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slug = btn.getAttribute('data-slug');
      const base = (getState().workerBaseUrl || window.location.origin).replace(/\/+$/, '');
      const shareUrl = `${base}/blink/${slug}`;
      copyToClipboard(shareUrl, `Copied X Blink URL (/blink/${slug})!`);
    });
  });

  // Post endpoint directly to X with OpenGraph + Blink card
  container.querySelectorAll('.js-share-x-endpoint').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      const toolId = btn.getAttribute('data-tool-id');
      const tool = getToolById(toolId);
      const xUrl = buildXShareIntentUrl({
        baseUrl: getState().workerBaseUrl || window.location.origin,
        slug: tool.slug,
        title: tool.name,
        priceUsdc: tool.priceUsdc,
      });
      window.open(xUrl, '_blank', 'noopener,noreferrer');
    });
  });

  // Open payka.link Gate in Tool Detail
  container.querySelectorAll('.js-open-gate').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      const toolId = btn.getAttribute('data-tool-id');
      navigate('tool-detail', { toolId, report: null });
    });
  });
}
