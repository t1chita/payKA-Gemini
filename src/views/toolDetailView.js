/**
 * payKA — Tool Detail View
 * 3-State Flow: Locked (HTTP 402) -> Loading (3-Step Pipeline) -> Unlocked (HTTP 200 OK Report)
 * Features:
 * - Mint address input + quick-fill pills (BONK, JUP, WIF, POPCAT)
 * - Grounded CoinGecko endpoints list
 * - Coral HTTP 402 paywall with 95% Seller / 5% payKA breakdown
 * - Rough.js Safety Score Gauge + 4 Metric Cards with 7d sparklines & clickable Source: CoinGecko ↗ buttons
 * - 3-bullet Executive Memo with rough-notation bracket + Copy Markdown / Download JSON
 */

import { getState, getToolById, recordUnlock } from '../store.js';
import {
  QUICK_TOKENS,
  resolveMintInput,
  fetchGroundedReport,
} from '../services/coingeckoService.js';
import {
  evaluateGuardrails,
  requestX402Challenge,
  settleX402Payment,
  checkChallengeStatus,
  deliverTelegramReport,
  buildHttpTrace,
} from '../services/paymentService.js';
import {
  drawSafetyGauge,
  drawSparkline,
  hydrateSketchIcons,
} from '../ui/roughGraphics.js';
import {
  clearAnnotations,
  annotatePaywallAndGuardrails,
  annotateUnlockedReport,
} from '../ui/annotations.js';
import {
  playClick,
  playCoinDrop,
  playUnlockSuccess,
  playGuardrailAlert,
} from '../ui/soundFX.js';
import {
  renderBackBarHtml,
  bindBackButton,
  buildXShareIntentUrl,
  refreshWiredElements,
  showToast,
  copyToClipboard,
  openSpendCapModal,
  openWalletModal,
  openCitationModal,
  escapeHtml,
} from '../ui/components.js';

let currentMintValue = QUICK_TOKENS[0].mint;
let currentQuotePriceValue = '';
let detailPhase = 'locked'; // 'locked' | 'loading' | 'unlocked'
let loadingStep = 1;
let currentReport = null;
let currentSettlement = null;
let mintValidationError = '';
let mobilePayChallenge = null; // { challengeId, reference, endpointUrl, actionUrl, dialToUrl, solanaPayUri }
let mobilePayStatusMsg = '';

export function initToolDetailState({ mint, report, settlement, autoApprovedOnce }) {
  if (mint) currentMintValue = mint;
  mintValidationError = '';
  mobilePayChallenge = null;
  mobilePayStatusMsg = '';
  if (report) {
    currentReport = report;
    currentSettlement = settlement || report.liveReceipt || null;
    detailPhase = 'unlocked';
  } else {
    currentReport = null;
    currentSettlement = null;
    detailPhase = 'locked';
  }
  return { autoApprovedOnce: Boolean(autoApprovedOnce) };
}

let activeGoBack = null;

export function renderToolDetailView(container, navigate, options = {}, goBack = null) {
  if (typeof goBack === 'function') activeGoBack = goBack;
  const state = getState();
  const tool = getToolById(state.selectedToolId);

  if (options.resetFromRoute) {
    initToolDetailState({
      mint: options.mint || state.selectedMint || QUICK_TOKENS[0].mint,
      report: options.report || null,
      settlement: options.settlement || null,
      autoApprovedOnce: options.autoApprovedOnce,
    });
  }

  const sellerPayout = (tool.priceUsdc * 0.95).toFixed(4);
  const platformFee = (tool.priceUsdc * 0.05).toFixed(4);
  const guard = evaluateGuardrails(tool.priceUsdc, state);

  container.innerHTML = `
    <div class="view-enter">
      <!-- History-Aware Back Bar -->
      ${renderBackBarHtml(`
        <span class="badge mono">/blink/${escapeHtml(tool.slug)}</span>
        <wired-button id="detail-copy-link" style="font-size: 12px;">Copy Blink Link</wired-button>
        <wired-button id="detail-share-x" class="btn-ink" style="font-size: 12px;">Share on X</wired-button>
      `)}

      <!-- Tool Header & Mint Selector Card -->
      <wired-card elevation="2" style="margin-bottom: 24px;">
        <div class="card-pad-lg">
          <div class="flex-between flex-wrap" style="margin-bottom: 12px;">
            <div>
              <div class="flex-row flex-wrap" style="margin-bottom: 6px;">
                <span class="badge badge-mint">${escapeHtml(tool.category)}</span>
                ${tool.mcpReady ? `<span class="badge mono">MCP Tool Ready</span>` : ''}
                <span class="badge mono">95% Direct → ${escapeHtml(tool.sellerWallet)}</span>
              </div>
              <h1 style="font-size: 36px; margin: 0;">${escapeHtml(tool.name)}</h1>
            </div>
            <div class="price-tag" style="font-size: 18px; padding: 8px 14px;">
              $${tool.priceUsdc.toFixed(2)} USDC / call
            </div>
          </div>

          <p style="color: var(--ink-muted); margin-bottom: 16px;">${escapeHtml(tool.description)}</p>

          <!-- Mint Input & Quick Fill Token Pills -->
          <div class="grid-2" style="gap: 18px; align-items: end;">
            <div class="form-field">
              <label class="form-label">Solana Token Mint Address (or Ticker)</label>
              <wired-input id="detail-mint-input" class="mono-input" placeholder="Paste Solana SPL mint address..." value="${escapeHtml(currentMintValue)}"></wired-input>
            </div>
            <div>
              <div class="form-label" style="margin-bottom: 6px;">Quick-Fill Demo Tokens</div>
              <div class="flex-row flex-wrap">
                ${QUICK_TOKENS.map(
                  (t) => `
                  <button type="button" class="pill-btn js-quick-mint ${currentMintValue === t.mint ? 'active' : ''}" data-mint="${t.mint}">
                    ${t.symbol}
                  </button>
                `
                ).join('')}
              </div>
            </div>
          </div>

          ${
            tool.id === 'swap-price-guard'
              ? `
            <div style="margin-top: 14px; max-width: 360px;" class="form-field">
              <label class="form-label">Proposed DEX Swap Quote Price (USD — optional)</label>
              <wired-input id="detail-quote-input" class="mono-input" type="number" step="0.000001" placeholder="Leave blank for live spot, or enter e.g. 0.00003" value="${escapeHtml(currentQuotePriceValue)}"></wired-input>
            </div>
          `
              : ''
          }

          ${
            mintValidationError
              ? `
            <div class="shake-alert" style="margin-top: 14px; padding: 10px 14px; border: 2px solid var(--coral-accent); background: var(--coral-fill); color: var(--coral-accent); border-radius: 8px; font-size: 13px; font-weight: 600;">
              ⚠ ${escapeHtml(mintValidationError)}
            </div>
          `
              : ''
          }

          <!-- Grounded CoinGecko Endpoints List -->
          <div style="margin-top: 16px; padding-top: 14px; border-top: 1.5px dashed rgba(26,26,26,0.2);">
            <div style="font-size: 11.5px; font-weight: 700; color: var(--ink-muted); margin-bottom: 8px;">
              GROUNDED COINGECKO ANALYST &amp; ONCHAIN API ENDPOINTS QUERIED:
            </div>
            <div class="endpoint-chip-list">
              ${tool.endpoints.map((ep) => `<span class="endpoint-chip">GET ${escapeHtml(ep)}</span>`).join('')}
            </div>
          </div>
        </div>
      </wired-card>

      <!-- Dynamic 3-State Content: Locked (402) | Loading (Pipeline) | Unlocked (200 OK) -->
      <div id="detail-stage-mount">
        ${renderStageHtml(tool, guard, sellerPayout, platformFee)}
      </div>
    </div>
  `;

  hydrateSketchIcons(container);
  refreshWiredElements(container);

  // Post-render stage graphics & annotations
  if (detailPhase === 'locked') {
    annotatePaywallAndGuardrails(container);
  } else if (detailPhase === 'unlocked' && currentReport) {
    const gaugeSvg = container.querySelector('#report-safety-gauge');
    drawSafetyGauge(
      gaugeSvg,
      currentReport.safetyScore,
      currentReport.riskLabel,
      currentReport.riskTone
    );

    currentReport.metrics.forEach((metric) => {
      const sparkSvg = container.querySelector(`#spark-${metric.id}`);
      drawSparkline(sparkSvg, metric.sparkline, metric.strokeColor, metric.fillColor);
    });

    annotateUnlockedReport(container);
  } else {
    clearAnnotations();
  }

  // Event Wiring
  bindBackButton(container, activeGoBack || (() => navigate('explore')));

  container.querySelector('#detail-copy-link').addEventListener('click', () => {
    const baseOrigin = (getState().workerBaseUrl || window.location.origin).replace(/\/+$/, '');
    const shareUrl = `${baseOrigin}/blink/${encodeURIComponent(tool.slug)}?mint=${encodeURIComponent(currentMintValue)}`;
    copyToClipboard(shareUrl, `Copied X Blink link (/blink/${tool.slug})!`);
  });

  container.querySelector('#detail-share-x').addEventListener('click', () => {
    playClick();
    const reportSummary =
      detailPhase === 'unlocked' && currentReport
        ? `${currentReport.token.symbol} (${currentReport.safetyScore}/100 ${currentReport.riskLabel}) | Liquidity: ${currentReport.token.liquidityDisplay} | Top 10: ${currentReport.token.top10Display}`
        : '';
    const xUrl = buildXShareIntentUrl({
      baseUrl: getState().workerBaseUrl || window.location.origin,
      slug: tool.slug,
      title: tool.name,
      priceUsdc: tool.priceUsdc,
      mint: currentMintValue,
      reportSummary,
    });
    window.open(xUrl, '_blank', 'noopener,noreferrer');
  });

  const mintInput = container.querySelector('#detail-mint-input');
  mintInput.addEventListener('input', (e) => {
    currentMintValue = (e.target.value || '').trim();
    if (mintValidationError) {
      mintValidationError = '';
    }
  });

  const quoteInput = container.querySelector('#detail-quote-input');
  if (quoteInput) {
    quoteInput.addEventListener('input', (e) => {
      currentQuotePriceValue = (e.target.value || '').trim();
    });
  }

  container.querySelectorAll('.js-quick-mint').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      currentMintValue = btn.getAttribute('data-mint');
      mintValidationError = '';
      if (detailPhase === 'unlocked') {
        detailPhase = 'locked';
        currentReport = null;
      }
      renderToolDetailView(container, navigate);
    });
  });

  // Locked -> Trigger Unlock Pipeline (100% Live CoinGecko Pro API)
  const runUnlockPipeline = async () => {
    const checkMint = resolveMintInput(currentMintValue);
    if (!checkMint.ok) {
      mintValidationError = checkMint.error;
      playGuardrailAlert();
      showToast(checkMint.error, 'coral');
      renderToolDetailView(container, navigate);
      return;
    }

    mintValidationError = '';
    detailPhase = 'loading';
    loadingStep = 1;
    playCoinDrop();
    renderToolDetailView(container, navigate);

    try {
      const extraParams =
        tool.id === 'swap-price-guard' && currentQuotePriceValue
          ? { quotePrice: currentQuotePriceValue }
          : {};
      const challenge = await requestX402Challenge(tool, checkMint.mint, extraParams);
      await new Promise((r) => setTimeout(r, 240));

      loadingStep = 2;
      renderToolDetailView(container, navigate);
      const settlement = await settleX402Payment(challenge, getState().wallet);
      await new Promise((r) => setTimeout(r, 240));

      loadingStep = 3;
      renderToolDetailView(container, navigate);
      const report = await fetchGroundedReport(
        tool,
        checkMint.mint,
        settlement,
        extraParams
      );

      const trace = buildHttpTrace(challenge, settlement, report);
      recordUnlock({ tool, report, settlement, trace });

      currentReport = report;
      currentSettlement = settlement;
      detailPhase = 'unlocked';
      playUnlockSuccess();
      showToast(
        `HTTP 200 OK · Live ${report.token.symbol} report unlocked (${report.groundedProvider})`,
        'mint'
      );

      // P0-7: If opened from Telegram Mini App with signed delivery token, relay confirmation to chat
      const tgCtx = getState().telegramContext;
      if (tgCtx?.chatId && tgCtx?.deliverToken && settlement?.paymentSignature) {
        deliverTelegramReport({
          chatId: tgCtx.chatId,
          challengeId: tgCtx.challengeId || settlement.challengeId || '',
          deliverToken: tgCtx.deliverToken,
          slug: tool.slug,
          mint: checkMint.mint,
          signature: settlement.paymentSignature,
        }).catch(() => {});
      }

      renderToolDetailView(container, navigate);
    } catch (err) {
      detailPhase = 'locked';
      mintValidationError = err.message || 'Unlock failed.';
      playGuardrailAlert();
      showToast(mintValidationError, 'coral');
      renderToolDetailView(container, navigate);
    }
  };

  const unlockBtn = container.querySelector('#detail-unlock-btn');
  if (unlockBtn) {
    unlockBtn.addEventListener('click', () => {
      const latestGuard = evaluateGuardrails(tool.priceUsdc, getState());
      if (!latestGuard.allowed) {
        if (latestGuard.code === 'LOW_BALANCE' || latestGuard.code === 'WALLET_NOT_CONNECTED') {
          playGuardrailAlert();
          showToast(latestGuard.message, latestGuard.code === 'WALLET_NOT_CONNECTED' ? 'gold' : 'coral');
          openWalletModal();
        } else {
          openSpendCapModal({
            tool,
            reasonMessage: latestGuard.message,
            onApproveOnce: runUnlockPipeline,
          });
        }
        return;
      }
      runUnlockPipeline();
    });
  }

  // P0-7: Mobile & Telegram Solana Pay Transaction-Request Checkout (works with zero desktop extensions)
  const startMobilePayBtn = container.querySelector('#detail-mobile-pay-btn');
  if (startMobilePayBtn) {
    startMobilePayBtn.addEventListener('click', async () => {
      playClick();
      const checkMint = resolveMintInput(currentMintValue);
      if (!checkMint.ok) {
        mintValidationError = checkMint.error;
        playGuardrailAlert();
        showToast(checkMint.error, 'coral');
        renderToolDetailView(container, navigate);
        return;
      }

      try {
        const extraParams =
          tool.id === 'swap-price-guard' && currentQuotePriceValue
            ? { quotePrice: currentQuotePriceValue }
            : {};
        const challenge = await requestX402Challenge(tool, checkMint.mint, extraParams);
        const baseOrigin = (getState().workerBaseUrl || window.location.origin).replace(/\/+$/, '');
        const tgCtx = getState().telegramContext;
        const activeChallengeId = tgCtx?.challengeId || challenge.challengeId;
        const actionHttps = `${baseOrigin}/api/actions/${encodeURIComponent(tool.slug)}?mint=${encodeURIComponent(checkMint.mint)}&challengeId=${encodeURIComponent(activeChallengeId)}`;
        const actionUri = `solana-action:${actionHttps}`;
        mobilePayChallenge = {
          challenge,
          challengeId: activeChallengeId,
          reference: challenge.reference,
          mint: checkMint.mint,
          extraParams,
          dialToUrl: `https://dial.to/?action=${encodeURIComponent(actionUri)}`,
          solanaPayUri: `solana:${encodeURIComponent(actionHttps)}`,
        };
        mobilePayStatusMsg = `Challenge ${activeChallengeId} created. Approve in Phantom/Solflare Mobile, then tap Verify Onchain & Unlock.`;
        renderToolDetailView(container, navigate);
      } catch (err) {
        playGuardrailAlert();
        showToast(err.message || 'Could not initialize Solana Pay checkout.', 'coral');
      }
    });
  }

  const verifyMobilePayBtn = container.querySelector('#detail-verify-mobile-pay');
  if (verifyMobilePayBtn && mobilePayChallenge) {
    verifyMobilePayBtn.addEventListener('click', async () => {
      playClick();
      verifyMobilePayBtn.textContent = 'Checking Solana RPC...';
      try {
        const status = await checkChallengeStatus(mobilePayChallenge.challengeId);
        if (!status.paid || !status.signature) {
          mobilePayStatusMsg =
            'No confirmed transfer detected yet for this challenge reference key. Finish signing in your mobile wallet and retry.';
          playGuardrailAlert();
          showToast(mobilePayStatusMsg, 'gold');
          renderToolDetailView(container, navigate);
          return;
        }

        const settlement = {
          endpointUrl: mobilePayChallenge.challenge.endpointUrl,
          challengeId: mobilePayChallenge.challengeId,
          reference: mobilePayChallenge.reference,
          paymentSignature: status.signature,
          signature: status.signature,
          shortSignature: `${status.signature.slice(0, 6)}...${status.signature.slice(-6)}`,
          solscanUrl: `https://solscan.io/tx/${status.signature}`,
          network: mobilePayChallenge.challenge.body.network || 'solana-mainnet',
          mode: 'solana_rpc',
          from: 'Mobile Wallet (Solana Pay)',
          toSeller: mobilePayChallenge.challenge.body.seller_wallet,
          toPlatform: mobilePayChallenge.challenge.body.platform_wallet,
          amountUsdc: mobilePayChallenge.challenge.body.price_usdc,
          sellerPayoutUsdc: mobilePayChallenge.challenge.body.seller_payout_usdc,
          paykaFeeUsdc: mobilePayChallenge.challenge.body.payka_fee_usdc,
          settledAt: new Date().toISOString(),
          challengeMs: mobilePayChallenge.challenge.challengeMs || 0,
          proofHeader: {
            'PAYMENT-SIGNATURE': status.signature,
            'X-Payment-Challenge-Id': mobilePayChallenge.challengeId,
          },
        };

        const report = await fetchGroundedReport(
          tool,
          mobilePayChallenge.mint,
          settlement,
          mobilePayChallenge.extraParams
        );
        const trace = buildHttpTrace(mobilePayChallenge.challenge, settlement, report);
        recordUnlock({ tool, report, settlement, trace });

        const tgCtx = getState().telegramContext;
        if (tgCtx?.chatId && tgCtx?.deliverToken) {
          deliverTelegramReport({
            chatId: tgCtx.chatId,
            challengeId: tgCtx.challengeId || mobilePayChallenge.challengeId,
            deliverToken: tgCtx.deliverToken,
            slug: tool.slug,
            mint: mobilePayChallenge.mint,
            signature: status.signature,
          }).catch(() => {});
        }

        currentReport = report;
        currentSettlement = settlement;
        mobilePayChallenge = null;
        detailPhase = 'unlocked';
        playUnlockSuccess();
        showToast(`Verified onchain via reference key. Unlocked ${report.token.symbol} report.`, 'mint');
        renderToolDetailView(container, navigate);
      } catch (err) {
        playGuardrailAlert();
        mobilePayStatusMsg = err.message || 'Verification failed.';
        showToast(mobilePayStatusMsg, 'coral');
        renderToolDetailView(container, navigate);
      }
    });
  }

  // Unlocked Report Actions
  if (detailPhase === 'unlocked' && currentReport) {
    container.querySelectorAll('.js-open-citation').forEach((btn) => {
      btn.addEventListener('click', () => {
        const metricId = btn.getAttribute('data-metric-id');
        const metric = currentReport.metrics.find((m) => m.id === metricId);
        if (metric) openCitationModal(metric);
      });
    });

    const copyMdBtn = container.querySelector('#report-copy-md');
    if (copyMdBtn) {
      copyMdBtn.addEventListener('click', () => {
        const md = buildMarkdownReport(currentReport, tool);
        copyToClipboard(md, 'Grounded Markdown report copied!');
      });
    }

    const dlJsonBtn = container.querySelector('#report-dl-json');
    if (dlJsonBtn) {
      dlJsonBtn.addEventListener('click', () => {
        playClick();
        const blob = new Blob([JSON.stringify(currentReport, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `payka-${currentReport.token.symbol.toLowerCase()}-${tool.slug}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Downloaded grounded JSON report!', 'mint');
      });
    }

    const recheckBtn = container.querySelector('#report-run-another');
    if (recheckBtn) {
      recheckBtn.addEventListener('click', () => {
        playClick();
        detailPhase = 'locked';
        currentReport = null;
        renderToolDetailView(container, navigate);
      });
    }

    const traceBtn = container.querySelector('#report-view-trace');
    if (traceBtn) {
      traceBtn.addEventListener('click', () => {
        playClick();
        navigate('inspector');
      });
    }
  }

  // Auto-run unlock if user clicked "Approve Once" from Explore Tools
  if (options.autoApprovedOnce && detailPhase === 'locked') {
    setTimeout(() => runUnlockPipeline(), 80);
  }
}

function renderStageHtml(tool, guard, sellerPayout, platformFee) {
  if (detailPhase === 'loading') {
    const progressVal = loadingStep === 1 ? 33 : loadingStep === 2 ? 68 : 96;
    return `
      <wired-card elevation="3">
        <div class="card-pad-lg">
          <div class="flex-between flex-wrap" style="margin-bottom: 12px;">
            <div class="flex-row">
              <wired-spinner spinning></wired-spinner>
              <div>
                <h2 style="font-size: 28px; margin: 0;">Executing x402 Solana Micropayment Pipeline...</h2>
                <div style="font-size: 13px; color: var(--ink-muted);">Non-custodial settlement + live CoinGecko data grounding</div>
              </div>
            </div>
            <span class="badge badge-gold mono">${progressVal}%</span>
          </div>

          <wired-progress value="${progressVal}" min="0" max="100" percentage></wired-progress>

          <div class="pipeline-steps">
            <div class="pipeline-step-card ${loadingStep > 1 ? 'done' : 'active'}">
              <div class="mono" style="font-size: 12px; font-weight: 700; margin-bottom: 4px;">STEP 1 · HTTP 402</div>
              <strong>Challenge Negotiated</strong>
              <p style="font-size: 12.5px; color: var(--ink-muted); margin: 4px 0 0;">Received x402 header requiring $${tool.priceUsdc.toFixed(2)} USDC on Solana.</p>
            </div>
            <div class="pipeline-step-card ${loadingStep > 2 ? 'done' : loadingStep === 2 ? 'active' : ''}">
              <div class="mono" style="font-size: 12px; font-weight: 700; margin-bottom: 4px;">STEP 2 · SOLANA USDC</div>
              <strong>Atomic 95/5 Settlement</strong>
              <p style="font-size: 12.5px; color: var(--ink-muted); margin: 4px 0 0;">Direct SPL transfer to ${escapeHtml(tool.sellerWallet)} with X-Payment-Proof.</p>
            </div>
            <div class="pipeline-step-card ${loadingStep === 3 ? 'active' : ''}">
              <div class="mono" style="font-size: 12px; font-weight: 700; margin-bottom: 4px;">STEP 3 · COINGECKO API</div>
              <strong>Grounding Metrics</strong>
              <p style="font-size: 12.5px; color: var(--ink-muted); margin: 4px 0 0;">Compiling liquidity, Top 10 holders, 7d OHLCV &amp; source citations.</p>
            </div>
          </div>
        </div>
      </wired-card>
    `;
  }

  if (detailPhase === 'unlocked' && currentReport) {
    const r = currentReport;
    const sigText =
      currentSettlement?.shortSignature ||
      currentSettlement?.short_signature ||
      r.liveReceipt?.short_signature ||
      'verified';
    const solscanHref =
      currentSettlement?.solscanUrl ||
      currentSettlement?.solscan_url ||
      r.liveReceipt?.solscan_url ||
      'https://solscan.io';

    return `
      <div class="stack-lg">
        <!-- Mint 200 OK Success Banner -->
        <wired-card elevation="3" class="card-mint">
          <div class="card-pad-lg">
            <div class="flex-between flex-wrap" style="margin-bottom: 16px;">
              <div class="flex-row flex-wrap">
                <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="unlock" data-icon-color="#0D9488"></svg>
                <span class="badge badge-mint mono" style="font-size: 12.5px;">HTTP 200 OK · PAYMENT VERIFIED</span>
                <span class="badge badge-gold mono" style="font-size: 11px;">
                  ⚡ LIVE COINGECKO PRO
                </span>
                ${
                  r.swapGuard
                    ? `<span class="badge ${r.swapGuard.status === 'SAFE' ? 'badge-mint' : 'badge-coral'} mono" style="font-size: 11px;">SWAP GUARD: ${escapeHtml(r.swapGuard.status)}</span>`
                    : ''
                }
                <span class="mono" style="font-size: 12px; color: var(--ink-muted);">
                  Tx: <a href="${solscanHref}" target="_blank" rel="noopener">${sigText} ↗</a> · Settled directly to ${escapeHtml(tool.sellerWallet)}
                </span>
              </div>
              <div class="flex-row flex-wrap">
                <wired-button id="report-copy-md" style="font-size: 12px;">Copy Markdown</wired-button>
                <wired-button id="report-dl-json" style="font-size: 12px;">Download JSON</wired-button>
                <wired-button id="report-view-trace" class="btn-gold" style="font-size: 12px;">Inspect HTTP Trace</wired-button>
              </div>
            </div>

            <!-- Rough.js Safety Gauge + Token Summary -->
            <div class="report-hero-grid">
              <div class="gauge-box">
                <svg id="report-safety-gauge" width="220" height="208" viewBox="0 0 220 208" aria-label="Safety Score Gauge"></svg>
                <div style="margin-top: 4px; font-weight: 700; font-size: 13.5px;">
                  <span data-annotate="report-score" class="mono">${r.safetyScore} / 100 ${r.riskLabel}</span>
                </div>
              </div>

              <div class="stack-md">
                <div>
                  <div class="flex-row flex-wrap" style="margin-bottom: 6px;">
                    <h2 style="font-size: 32px; margin: 0;">${escapeHtml(r.token.name)} (${escapeHtml(r.token.symbol)})</h2>
                    <span class="badge mono">${escapeHtml(r.token.mint.slice(0, 6))}...${escapeHtml(r.token.mint.slice(-6))}</span>
                  </div>
                  <div style="font-size: 13px; color: var(--ink-muted);">
                    Grounded via <strong>${escapeHtml(r.groundedProvider)}</strong> · Fetched <span class="mono">${escapeHtml(r.fetchedAt)}</span>
                  </div>
                </div>

                <!-- 3-Bullet Executive Memo with rough-notation ink bracket -->
                <div class="memo-box" data-annotate="report-memo">
                  <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.04em; color: var(--mint-accent); margin-bottom: 8px;">
                    EXECUTIVE INTELLIGENCE MEMO (3 VERIFIED FINDINGS)
                  </div>
                  <ul class="memo-list">
                    ${r.executiveMemo.map((line) => `<li style="font-size: 14px;">${escapeHtml(line)}</li>`).join('')}
                  </ul>
                </div>

                <div class="flex-between flex-wrap">
                  <span style="font-size: 12px; color: var(--ink-muted);">
                    Click any <strong>Source: CoinGecko ↗</strong> button below to inspect the raw JSON payload.
                  </span>
                  <wired-button id="report-run-another" style="font-size: 12px;">Check Another Token</wired-button>
                </div>
              </div>
            </div>
          </div>
        </wired-card>

        <!-- 4 Grounded Metric Cards with 7d Rough.js Sparklines & Clickable Source Citations -->
        <div class="grid-4">
          ${r.metrics
            .map((m) => {
              const annotateAttr =
                m.id === 'liquidity'
                  ? 'data-annotate="metric-liquidity"'
                  : m.id === 'holders'
                  ? 'data-annotate="metric-holders"'
                  : '';
              return `
              <wired-card elevation="2">
                <div class="card-pad metric-card-inner">
                  <div>
                    <div style="font-size: 12px; font-weight: 700; color: var(--ink-muted); margin-bottom: 4px;">
                      ${escapeHtml(m.label)}
                    </div>
                    <div class="metric-val">
                      <span ${annotateAttr}>${escapeHtml(m.value)}</span>
                    </div>
                    <div style="font-size: 12px; color: var(--ink-muted); margin-top: 2px;">
                      ${escapeHtml(m.delta)}
                    </div>
                  </div>

                  <svg id="spark-${m.id}" class="metric-sparkline-svg" viewBox="0 0 220 52" aria-label="7-day sparkline for ${escapeHtml(m.label)}"></svg>

                  <button type="button" class="source-cite-btn js-open-citation" data-metric-id="${m.id}">
                    ${escapeHtml(m.sourceLabel)}
                  </button>
                </div>
              </wired-card>
            `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  // Default: Locked Coral HTTP 402 Paywall Gate
  return `
    <wired-card elevation="3" class="card-coral">
      <div class="card-pad-lg">
        <div class="paywall-gate-inner">
          <div class="stack-md">
            <div class="flex-row flex-wrap">
              <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="lock" data-icon-color="#DC2626"></svg>
              <span class="mono" style="font-weight: 700; font-size: 15px; color: var(--coral-accent);">
                <span data-annotate="http-402">HTTP 402 PAYMENT REQUIRED</span>
              </span>
            </div>

            <h2 style="font-size: 32px; margin: 0;">Unlock Grounded CoinGecko Report in One Coin Drop</h2>

            <p style="font-size: 14.5px; color: var(--ink-primary); margin: 0;">
              No account creation. No monthly subscription. Drop <strong>$${tool.priceUsdc.toFixed(2)} USDC</strong> via Solana <code>x402</code> and receive the verified safety gauge, 7-day sparklines, raw JSON source citations, and executive memo.
            </p>

            ${
              !guard.allowed
                ? `
              <div style="padding: 10px 14px; background: var(--gold-fill); border-radius: 6px; font-size: 13px; font-weight: 600;">
                <span data-annotate="cap-warning">⚠ Guardrail Notice: ${escapeHtml(guard.message)}</span>
              </div>
            `
                : ''
            }

            <div class="flex-row flex-wrap" style="gap: 10px;">
              <wired-button id="detail-unlock-btn" class="btn-gold" elevation="2" style="font-size: 15px;">
                Drop $${tool.priceUsdc.toFixed(2)} USDC &amp; Unlock Report
              </wired-button>
              <wired-button id="detail-mobile-pay-btn" style="font-size: 13px;">
                Pay on Mobile / Telegram (Solana Pay)
              </wired-button>
              <span class="mono" style="font-size: 12px; color: var(--ink-muted);">
                ${
                  getState().wallet.connectedReal
                    ? `Wallet: ${escapeHtml(getState().wallet.address)} ($${Number(getState().wallet.realBalanceUsdc || 0).toFixed(2)} USDC)`
                    : 'No desktop wallet connected'
                }
              </span>
            </div>

            ${
              mobilePayChallenge
                ? `
              <div style="margin-top: 10px; padding: 14px; border: 2px solid var(--border-ink); border-radius: 8px; background: var(--bg-surface);" class="stack-sm">
                <div class="flex-between flex-wrap">
                  <strong class="mono" style="font-size: 12.5px;">Solana Pay Mobile &amp; Telegram Checkout</strong>
                  <span class="badge badge-mint mono">${escapeHtml(mobilePayChallenge.challengeId)}</span>
                </div>
                <div style="font-size: 12.5px; color: var(--ink-muted);">
                  ${escapeHtml(mobilePayStatusMsg)}
                </div>
                <div class="flex-row flex-wrap" style="gap: 8px; margin-top: 4px;">
                  <a href="${escapeHtml(mobilePayChallenge.dialToUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration: none;">
                    <wired-button class="btn-gold" style="font-size: 12px;">Open Phantom / Solflare (dial.to)</wired-button>
                  </a>
                  <a href="${escapeHtml(mobilePayChallenge.solanaPayUri)}" style="text-decoration: none;">
                    <wired-button style="font-size: 12px;">Open Solana Pay Wallet</wired-button>
                  </a>
                  <wired-button id="detail-verify-mobile-pay" class="btn-mint" style="font-size: 12px;">
                    Verify Onchain &amp; Unlock
                  </wired-button>
                </div>
              </div>
            `
                : ''
            }
          </div>

          <div class="split-breakdown-box">
            <div style="font-size: 12px; font-weight: 700; color: var(--ink-muted); margin-bottom: 10px;">
              NON-CUSTODIAL SOLANA USDC SPLIT
            </div>
            <div class="flex-between" style="margin-bottom: 8px; font-size: 13.5px;">
              <span>Seller Payout (95%)</span>
              <strong class="mono" style="color: var(--mint-accent);">$${sellerPayout} USDC</strong>
            </div>
            <div class="flex-between" style="margin-bottom: 8px; font-size: 13.5px;">
              <span>payKA Protocol Fee (5%)</span>
              <strong class="mono">$${platformFee} USDC</strong>
            </div>
            <wired-divider style="margin: 10px 0;"></wired-divider>
            <div class="flex-between" style="font-size: 14px;">
              <strong>Direct Destination</strong>
              <span class="mono" style="font-weight: 700;">${escapeHtml(tool.sellerWallet || getState().workerTreasuryWalletShort)}</span>
            </div>
            <div style="font-size: 11.5px; color: var(--ink-muted); margin-top: 8px;">
              Settled directly on Solana mainnet — payKA never holds buyer or seller funds.
            </div>
          </div>
        </div>
      </div>
    </wired-card>
  `;
}

function buildMarkdownReport(report, tool) {
  return [
    `# payKA Intelligence Report — ${report.token.name} (${report.token.symbol})`,
    `- **Tool:** ${tool.name} ($${tool.priceUsdc.toFixed(2)} USDC via x402)`,
    `- **Mint:** \`${report.token.mint}\``,
    `- **Safety Score:** **${report.safetyScore} / 100 ${report.riskLabel}**`,
    `- **Provider:** ${report.groundedProvider} (${report.fetchedAt})`,
    '',
    '## Grounded Metrics',
    ...report.metrics.map(
      (m) => `- **${m.label}:** ${m.value} (${m.delta}) — Source: \`${m.citation.endpoint}\``
    ),
    '',
    '## Executive Memo',
    ...report.executiveMemo.map((line) => `- ${line}`),
  ].join('\n');
}
