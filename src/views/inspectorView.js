/**
 * payKA — Protocol Inspector & Edge Cases View (Zero Dummy/Mock Trace)
 *
 * Displays ONLY real live HTTP 402 -> Solana USDC -> HTTP 200 OK traces captured
 * from your actual Cloudflare Worker + CoinGecko Analyst API v3 calls.
 * When no trace has been captured yet, provides a 1-click button to execute a live trace.
 */

import {
  getState,
  getToolById,
  recordUnlock,
  setInspectorEmptySellerPreview,
} from '../store.js';
import {
  QUICK_TOKENS,
  resolveMintInput,
  fetchGroundedReport,
} from '../services/coingeckoService.js';
import {
  requestX402Challenge,
  settleX402Payment,
  buildHttpTrace,
} from '../services/paymentService.js';
import { drawProtocolArrow, hydrateSketchIcons } from '../ui/roughGraphics.js';
import { clearAnnotations, annotatePaywallAndGuardrails } from '../ui/annotations.js';
import { playClick, playCoinDrop, playGuardrailAlert, playUnlockSuccess } from '../ui/soundFX.js';
import {
  renderBackBarHtml,
  bindBackButton,
  renderPlugAndPlayHtml,
  bindPlugAndPlay,
  refreshWiredElements,
  showToast,
  copyToClipboard,
  openSpendCapModal,
  openWalletModal,
  escapeHtml,
} from '../ui/components.js';

let edgeInvalidMintMsg = '';
let runningLiveTrace = false;

export function renderInspectorView(container, navigate, goBack) {
  clearAnnotations();
  const state = getState();
  const trace = state.latestTrace;
  const daoTool = getToolById('dao-treasury-audit');
  const rugTool = getToolById('rug-check');
  const baseUrl = state.workerBaseUrl || 'http://localhost:8787';
  const traceMint = trace?.mint || QUICK_TOKENS[0].mint;

  const curlSnippet = `curl -i "${baseUrl}/api/v1/rug-check?mint=${traceMint}" \\
  -H "PAYMENT-SIGNATURE: ${trace?.step2SolanaTx?.details?.['PAYMENT-SIGNATURE'] || 'demo_tx_judge_test'}"`;

  container.innerHTML = `
    <div class="view-enter">
      ${renderBackBarHtml()}

      <div class="view-header">
        <div>
          <h1 class="view-title">x402 Protocol Inspector &amp; Edge Cases</h1>
          <p class="view-subtitle">
            Inspect the real live <code>HTTP 402 → Solana USDC → HTTP 200 OK</code> handshake captured from your latest CoinGecko Pro unlock, and test production edge cases.
          </p>
        </div>
        <div class="flex-row flex-wrap">
          <wired-button id="inspector-copy-curl" style="font-size: 12.5px;">Copy x402 cURL</wired-button>
          <wired-button id="inspector-run-live" class="btn-mint" style="font-size: 12.5px;">
            ${runningLiveTrace ? 'Capturing Live Trace...' : 'Run Live BONK 402 → 200 Trace'}
          </wired-button>
        </div>
      </div>

      ${
        !trace
          ? `
        <wired-card elevation="2" style="margin-bottom: 24px;">
          <div class="card-pad-lg" style="text-align: center;">
            <span class="badge badge-gold mono" style="margin-bottom: 10px;">NO DUMMY TRACE — AWAITING LIVE CALL</span>
            <h2 style="font-size: 30px; margin-bottom: 8px;">No Live x402 Trace Captured Yet</h2>
            <p style="color: var(--ink-muted); max-width: 580px; margin: 0 auto 18px;">
              All pre-seeded dummy traces have been removed. Click below to execute a real <code>HTTP 402 → 200 OK</code> call against <code>${escapeHtml(baseUrl)}/api/v1/rug-check</code> and inspect live CoinGecko Analyst API headers &amp; JSON.
            </p>
            <wired-button id="inspector-empty-run-live" class="btn-gold" elevation="2">
              ${runningLiveTrace ? 'Running Live CoinGecko Pro Call...' : 'Execute Live BONK x402 Trace ($0.25 Demo USDC)'}
            </wired-button>
          </div>
        </wired-card>
      `
          : `
        <!-- Live Trace Meta Bar -->
        <wired-card elevation="2" style="margin-bottom: 22px;">
          <div class="card-pad flex-between flex-wrap">
            <div class="flex-row flex-wrap">
              <span class="badge badge-gold mono">⚡ LIVE HTTP 402 → 200 TRACE</span>
              <strong>${escapeHtml(trace.toolName)}</strong>
              <span class="badge mono">${escapeHtml(trace.tokenSymbol)}</span>
            </div>
            <div class="mono" style="font-size: 12px; color: var(--ink-muted);">
              Measured E2E Latency: <strong>${trace.totalLatencyMs}ms</strong> · Captured ${escapeHtml(trace.timestamp)}
            </div>
          </div>
        </wired-card>

        <!-- 3-Step HTTP 402 -> Solana Tx -> 200 OK Flow with Rough.js Arrows -->
        <div class="protocol-flow-grid">
          <!-- Step 1: HTTP 402 Challenge -->
          <wired-card elevation="2" class="card-coral">
            <div class="card-pad stack-sm" style="height: 100%;">
              <div class="flex-between">
                <strong style="font-family: var(--font-display); font-size: 22px;">${escapeHtml(trace.step1Challenge.title)}</strong>
                <span class="badge badge-coral mono"><span data-annotate="http-402">402</span></span>
              </div>
              <div class="mono" style="font-size: 11px; color: var(--coral-accent); word-break: break-all;">
                ${escapeHtml(trace.step1Challenge.requestLine)}
              </div>
              <pre class="code-block">${escapeHtml(
                Object.entries(trace.step1Challenge.headers)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join('\n')
              )}</pre>
            </div>
          </wired-card>

          <!-- Rough.js Arrow 1 -->
          <div class="flow-arrow-col">
            <svg id="proto-arrow-1" width="44" height="48" viewBox="0 0 44 48" aria-hidden="true"></svg>
          </div>

          <!-- Step 2: Solana USDC Tx -->
          <wired-card elevation="2" class="card-gold">
            <div class="card-pad stack-sm" style="height: 100%;">
              <div class="flex-between">
                <strong style="font-family: var(--font-display); font-size: 22px;">${escapeHtml(trace.step2SolanaTx.title)}</strong>
                <span class="badge badge-gold mono">95% / 5%</span>
              </div>
              <div class="mono" style="font-size: 11px;">
                Proof: <a href="${escapeHtml(trace.step2SolanaTx.solscanUrl)}" target="_blank" rel="noopener">${escapeHtml(trace.step2SolanaTx.signature)} ↗</a>
              </div>
              <pre class="code-block">${escapeHtml(JSON.stringify(trace.step2SolanaTx.details, null, 2))}</pre>
            </div>
          </wired-card>

          <!-- Rough.js Arrow 2 -->
          <div class="flow-arrow-col">
            <svg id="proto-arrow-2" width="44" height="48" viewBox="0 0 44 48" aria-hidden="true"></svg>
          </div>

          <!-- Step 3: HTTP 200 OK Grounded Response -->
          <wired-card elevation="2" class="card-mint">
            <div class="card-pad stack-sm" style="height: 100%;">
              <div class="flex-between">
                <strong style="font-family: var(--font-display); font-size: 22px;">${escapeHtml(trace.step3Response.title)}</strong>
                <span class="badge badge-mint mono">200 OK</span>
              </div>
              <div class="mono" style="font-size: 11px; color: var(--mint-accent);">
                Verified via CoinGecko Analyst API v3
              </div>
              <pre class="code-block">${escapeHtml(
                Object.entries(trace.step3Response.headers)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join('\n') +
                  '\n\n' +
                  JSON.stringify(trace.step3Response.body, null, 2)
              )}</pre>
            </div>
          </wired-card>
        </div>
      `
      }

      <!-- 3 Interactive Edge-Case Cards -->
      <div style="margin-top: 32px;">
        <h2 style="font-size: 32px; margin-bottom: 6px;">Interactive Edge-Case Simulators</h2>
        <p style="color: var(--ink-muted); margin-bottom: 18px;">
          Verify how payKA protects buyers, agents, and builders under real-world failure modes.
        </p>

        <div class="grid-3">
          <!-- Edge Case 1: Guardrail Blocked -->
          <wired-card elevation="2">
            <div class="card-pad stack-md" style="height: 100%; justify-content: space-between;">
              <div class="stack-sm">
                <div class="flex-between">
                  <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="warning" data-icon-color="#D97706"></svg>
                  <span class="badge badge-gold mono">Edge Case 1</span>
                </div>
                <h3 style="font-size: 24px; margin: 0;">Guardrail Blocked</h3>
                <p style="font-size: 13.5px; color: var(--ink-muted); margin: 0;">
                  Triggers the real spend-cap guardrail on the <strong>$0.50 Squads DAO Treasury Audit</strong> while per-call cap is <strong>$${state.guardrails.perCallCap.toFixed(2)}</strong>.
                </p>
                <div style="font-size: 12px; padding: 8px 10px; background: var(--gold-fill); border-radius: 6px;">
                  <span data-annotate="cap-warning">Intercepted before wallet signature!</span>
                </div>
              </div>
              <wired-button id="edge-trigger-guardrail" class="btn-gold" style="width: 100%; text-align: center;">
                Test $0.50 Guardrail Block
              </wired-button>
            </div>
          </wired-card>

          <!-- Edge Case 2: Invalid Mint / Low Balance -->
          <wired-card elevation="2">
            <div class="card-pad stack-md" style="height: 100%; justify-content: space-between;">
              <div class="stack-sm">
                <div class="flex-between">
                  <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="lock" data-icon-color="#DC2626"></svg>
                  <span class="badge badge-coral mono">Edge Case 2</span>
                </div>
                <h3 style="font-size: 24px; margin: 0;">Invalid Mint / Low Balance</h3>
                <p style="font-size: 13.5px; color: var(--ink-muted); margin: 0;">
                  Tests Base58 Solana mint validation (preventing wasted USDC calls) and insufficient balance recovery via the wallet modal.
                </p>
                ${
                  edgeInvalidMintMsg
                    ? `<div class="shake-alert" style="font-size: 12px; padding: 8px 10px; border: 1.5px solid var(--coral-accent); background: var(--coral-fill); color: var(--coral-accent); border-radius: 6px;">${escapeHtml(edgeInvalidMintMsg)}</div>`
                    : ''
                }
              </div>
              <div class="flex-row" style="gap: 8px;">
                <wired-button id="edge-invalid-mint" class="btn-coral" style="flex: 1; text-align: center; font-size: 12px;">
                  Test Bad Mint
                </wired-button>
                <wired-button id="edge-low-balance" style="flex: 1; text-align: center; font-size: 12px;">
                  Test Low USDC
                </wired-button>
              </div>
            </div>
          </wired-card>

          <!-- Edge Case 3: Empty Seller State -->
          <wired-card elevation="2">
            <div class="card-pad stack-md" style="height: 100%; justify-content: space-between;">
              <div class="stack-sm">
                <div class="flex-between">
                  <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="bolt"></svg>
                  <span class="badge badge-mint mono">Edge Case 3</span>
                </div>
                <h3 style="font-size: 24px; margin: 0;">Empty Seller State</h3>
                <p style="font-size: 13.5px; color: var(--ink-muted); margin: 0;">
                  Preview the zero-endpoint onboarding experience shown to first-time builders before publishing their first <code>payka.link</code>.
                </p>

                ${
                  state.inspectorEmptySellerPreview
                    ? `
                  <div style="padding: 12px; border: 2px dashed var(--border-ink); border-radius: 8px; background: var(--bg-canvas); text-align: center;">
                    <div style="font-weight: 700; margin-bottom: 4px;">0 Active Endpoints · $0.00 USDC</div>
                    <div style="font-size: 12px; color: var(--ink-muted); margin-bottom: 8px;">Launch your first CoinGecko x402 check in 60 seconds and keep 95%.</div>
                    <wired-button id="edge-empty-cta" class="btn-mint" style="font-size: 11.5px;">Launch First Endpoint →</wired-button>
                  </div>
                `
                    : ''
                }
              </div>

              <wired-button id="edge-toggle-empty" style="width: 100%; text-align: center;">
                ${state.inspectorEmptySellerPreview ? 'Hide Empty Seller Preview' : 'Preview Empty Seller State'}
              </wired-button>
            </div>
          </wired-card>
        </div>
      </div>

      <!-- 30-Second Plug & Play Integration Panel -->
      ${renderPlugAndPlayHtml({ slug: 'rug-check', mint: traceMint })}
    </div>
  `;

  if (trace) {
    drawProtocolArrow(container.querySelector('#proto-arrow-1'), '#DC2626');
    drawProtocolArrow(container.querySelector('#proto-arrow-2'), '#0D9488');
  }
  hydrateSketchIcons(container);
  refreshWiredElements(container);
  bindBackButton(container, goBack);
  bindPlugAndPlay(container);
  annotatePaywallAndGuardrails(container);

  const executeLiveTrace = async () => {
    if (runningLiveTrace) return;
    runningLiveTrace = true;
    playCoinDrop();
    renderInspectorView(container, navigate, goBack);
    try {
      const challenge = await requestX402Challenge(rugTool, QUICK_TOKENS[0].mint);
      const settlement = await settleX402Payment(challenge, getState().wallet);
      const report = await fetchGroundedReport(rugTool, QUICK_TOKENS[0].mint, settlement);
      const liveTrace = buildHttpTrace(challenge, settlement, report);
      recordUnlock({ tool: rugTool, report, settlement, trace: liveTrace });
      runningLiveTrace = false;
      playUnlockSuccess();
      showToast(`Captured real HTTP 402 → 200 OK trace for BONK (${liveTrace.totalLatencyMs}ms)!`, 'mint');
      renderInspectorView(container, navigate, goBack);
    } catch (err) {
      runningLiveTrace = false;
      playGuardrailAlert();
      showToast(err.message || 'Failed to capture live trace.', 'coral');
      renderInspectorView(container, navigate, goBack);
    }
  };

  container.querySelector('#inspector-copy-curl').addEventListener('click', () => {
    copyToClipboard(curlSnippet, 'Copied live x402 cURL command!');
  });

  container.querySelector('#inspector-run-live').addEventListener('click', executeLiveTrace);
  const emptyRunBtn = container.querySelector('#inspector-empty-run-live');
  if (emptyRunBtn) emptyRunBtn.addEventListener('click', executeLiveTrace);

  // Edge Case 1: Guardrail Blocked
  container.querySelector('#edge-trigger-guardrail').addEventListener('click', () => {
    openSpendCapModal({
      tool: daoTool,
      reasonMessage: `Guardrail Triggered: $${daoTool.priceUsdc.toFixed(2)} USDC exceeds your $${getState().guardrails.perCallCap.toFixed(2)}/call cap.`,
      onApproveOnce: () => {
        playUnlockSuccess();
        showToast('Single-call override approved! Opening live Squads DAO Audit...', 'mint');
        navigate('tool-detail', {
          toolId: daoTool.id,
          report: null,
          autoApprovedOnce: true,
        });
      },
    });
  });

  // Edge Case 2a: Invalid Mint
  container.querySelector('#edge-invalid-mint').addEventListener('click', () => {
    const res = resolveMintInput('0xNOT_A_SOLANA_MINT_123');
    edgeInvalidMintMsg = res.error;
    playGuardrailAlert();
    showToast('Blocked before HTTP 402 payment: invalid Solana Base58 mint.', 'coral');
    renderInspectorView(container, navigate, goBack);
  });

  // Edge Case 2b: Low Balance
  container.querySelector('#edge-low-balance').addEventListener('click', () => {
    playGuardrailAlert();
    showToast('Low USDC Balance check: open Wallet modal to top up.', 'coral');
    openWalletModal();
  });

  // Edge Case 3: Empty Seller State toggle
  container.querySelector('#edge-toggle-empty').addEventListener('click', () => {
    playClick();
    setInspectorEmptySellerPreview(!getState().inspectorEmptySellerPreview);
    renderInspectorView(container, navigate, goBack);
  });

  const emptyCta = container.querySelector('#edge-empty-cta');
  if (emptyCta) {
    emptyCta.addEventListener('click', () => {
      playClick();
      navigate('seller-studio');
    });
  }
}
