/**
 * payKA — Home View
 * 2-column Hero + Live BONK/JUP/WIF Vending Machine Sandbox + 3 Audience Cards
 */

import { getState, getToolById, recordUnlock } from '../store.js';
import { QUICK_TOKENS, fetchGroundedReport } from '../services/coingeckoService.js';
import {
  evaluateGuardrails,
  requestX402Challenge,
  settleX402Payment,
  buildHttpTrace,
} from '../services/paymentService.js';
import {
  drawCoinSlot,
  drawGoldCoin,
  hydrateSketchIcons,
} from '../ui/roughGraphics.js';
import { annotateHero } from '../ui/annotations.js';
import {
  playClick,
  playCoinDrop,
  playUnlockSuccess,
  playGuardrailAlert,
} from '../ui/soundFX.js';
import {
  refreshWiredElements,
  showToast,
  openSpendCapModal,
  openWalletModal,
  escapeHtml,
} from '../ui/components.js';

const SANDBOX_TOKENS = QUICK_TOKENS.slice(0, 3);

let selectedSandboxMint = SANDBOX_TOKENS[0].mint;
let sandboxUnlockedReport = null;
let sandboxUnlocking = false;

export function renderHomeView(container, navigate) {
  const state = getState();
  const rugTool = getToolById('rug-check');
  const activeToken = SANDBOX_TOKENS.find((t) => t.mint === selectedSandboxMint) || SANDBOX_TOKENS[0];

  container.innerHTML = `
    <div class="view-enter">
      <!-- 2-Column Hero -->
      <section class="grid-hero">
        <!-- Left Pitch Column -->
        <div>
          <div class="flex-row flex-wrap" style="margin-bottom: 14px;">
            <span class="badge badge-mint mono">HTTP 402 · x402 Protocol</span>
            <span class="badge badge-gold mono">CoinGecko + Solana AI Agents</span>
          </div>

          <h1 class="hero-headline">
            <span data-annotate="hero-highlight">Pay $0.10 per verified answer</span>,
            <span data-annotate="hero-crossed">not $99/month</span>.
          </h1>

          <p class="hero-lead">
            <strong>payKA</strong> is a plug-and-play micropayment vending machine for live
            <span data-annotate="hero-underline">CoinGecko onchain intelligence</span>.
            Drop Solana USDC per query—zero accounts, zero subscriptions, non-custodial 95% payouts.
          </p>

          <div class="hero-problem-box">
            <strong>Why payKA exists:</strong> Checking if a new Solana token is a rug pull normally forces traders &amp; AI agents into
            <strong>$99–$150/month subscriptions</strong> (Nansen/Arkham). Meanwhile, indie builders can't charge
            <strong>$0.05–$0.50 per check</strong> because Stripe fees ($0.30 + 2.9%) eat 100% of micropayments.
          </div>

          <div class="flex-row flex-wrap">
            <wired-button id="home-explore-btn" class="btn-mint" elevation="2">
              Explore ${state.tools.length} CoinGecko Tools →
            </wired-button>
            <wired-button id="home-seller-btn" class="btn-gold" elevation="2">
              Publish an x402 Endpoint (60s)
            </wired-button>
          </div>

          <div class="hero-stats-row">
            <div class="stat-chip">
              <div class="stat-chip-val">$0.05–$2.00</div>
              <div class="stat-chip-label">Pay-per-answer USDC</div>
            </div>
            <div class="stat-chip">
              <div class="stat-chip-val">95% Direct</div>
              <div class="stat-chip-label">Non-custodial to seller</div>
            </div>
            <div class="stat-chip">
              <div class="stat-chip-val">~400ms</div>
              <div class="stat-chip-label">Solana x402 settlement</div>
            </div>
          </div>
        </div>

        <!-- Right Live Vending Machine Sandbox -->
        <wired-card elevation="3">
          <div class="card-pad-lg">
            <div class="vending-header">
              <div class="flex-row">
                <svg class="sketch-icon" width="22" height="22" viewBox="0 0 20 20" data-sketch-icon="coin"></svg>
                <div>
                  <div style="font-family: var(--font-display); font-size: 24px; line-height: 1.1;">
                    Live Vending Machine Sandbox
                  </div>
                  <div style="font-size: 12px; color: var(--ink-muted);">
                    Test an instant <code>HTTP 402 → 200 OK</code> Solana USDC unlock
                  </div>
                </div>
              </div>
              <span class="price-tag">$0.25 USDC</span>
            </div>

            <!-- Token Picker Pills -->
            <div style="margin-bottom: 10px;">
              <div style="font-size: 12px; font-weight: 700; color: var(--ink-muted); margin-bottom: 8px;">
                1. SELECT SOLANA TOKEN TO AUDIT
              </div>
              <div class="flex-row flex-wrap">
                ${SANDBOX_TOKENS.map((t) => {
                  const isActive = t.mint === selectedSandboxMint;
                  return `
                    <button type="button" class="pill-btn js-sandbox-token ${isActive ? 'active' : ''}" data-mint="${t.mint}">
                      ${t.symbol}
                      <span style="font-weight: 500; color: var(--ink-muted); font-size: 10.5px;">${t.mint.slice(0, 4)}...${t.mint.slice(-4)}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>

            <!-- Rough.js Coin Slot Stage -->
            <div class="coin-slot-stage">
              <div class="coin-slot-visual">
                <svg id="sandbox-coin-actor" class="coin-drop-actor ${sandboxUnlocking ? 'dropping' : 'idle'}" width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"></svg>
                <svg id="sandbox-coin-slot" width="110" height="90" viewBox="0 0 110 90" aria-hidden="true"></svg>
              </div>
              <div style="flex: 1;">
                <div class="flex-row" style="margin-bottom: 6px;">
                  <span class="badge badge-coral mono" style="font-size: 10.5px;">HTTP 402 GATE</span>
                  <span class="mono" style="font-size: 11.5px; color: var(--ink-muted);">95% Seller / 5% payKA</span>
                </div>
                <div style="font-size: 13px; margin-bottom: 10px;">
                  Target: <strong>${escapeHtml(activeToken.name)} (${activeToken.symbol})</strong> · Live CoinGecko Analyst API v3.
                </div>
                <wired-button id="sandbox-drop-btn" class="btn-gold" elevation="2" style="width: 100%; text-align: center;">
                  ${sandboxUnlocking ? 'Querying Live CoinGecko Pro...' : `Drop $0.25 USDC & Unlock ${activeToken.symbol}`}
                </wired-button>
              </div>
            </div>

            <!-- Live Result Area -->
            ${
              sandboxUnlockedReport && sandboxUnlockedReport.token.mint === selectedSandboxMint
                ? `
              <div class="vending-result-box">
                <div class="flex-between flex-wrap" style="margin-bottom: 10px;">
                  <div class="flex-row">
                    <svg class="sketch-icon" width="20" height="20" viewBox="0 0 20 20" data-sketch-icon="unlock" data-icon-color="#0D9488"></svg>
                    <strong style="color: var(--mint-accent);">HTTP 200 OK · ${escapeHtml(sandboxUnlockedReport.token.symbol)} UNLOCKED</strong>
                  </div>
                  <span class="badge badge-mint mono">${sandboxUnlockedReport.safetyScore} / 100 ${sandboxUnlockedReport.riskLabel}</span>
                </div>

                <div class="grid-3" style="gap: 8px; margin-bottom: 12px;">
                  <div style="background: #fff; border: 1.5px solid #1A1A1A; border-radius: 6px; padding: 8px;">
                    <div style="font-size: 10.5px; color: var(--ink-muted);">Liquidity</div>
                    <div class="mono" style="font-weight: 700; font-size: 14px;">${sandboxUnlockedReport.token.liquidityDisplay}</div>
                  </div>
                  <div style="background: #fff; border: 1.5px solid #1A1A1A; border-radius: 6px; padding: 8px;">
                    <div style="font-size: 10.5px; color: var(--ink-muted);">Top 10 Holders</div>
                    <div class="mono" style="font-weight: 700; font-size: 14px;">${sandboxUnlockedReport.token.top10Display}</div>
                  </div>
                  <div style="background: #fff; border: 1.5px solid #1A1A1A; border-radius: 6px; padding: 8px;">
                    <div style="font-size: 10.5px; color: var(--ink-muted);">Spot Price</div>
                    <div class="mono" style="font-weight: 700; font-size: 14px;">${sandboxUnlockedReport.token.priceDisplay}</div>
                  </div>
                </div>

                <div class="flex-between flex-wrap">
                  <span class="mono" style="font-size: 11px; color: var(--ink-muted);">
                    ⚡ ${escapeHtml(sandboxUnlockedReport.groundedProvider)}
                  </span>
                  <wired-button id="sandbox-open-full-btn" class="btn-mint" style="font-size: 12px;">
                    Open Full Report &amp; Citations →
                  </wired-button>
                </div>
              </div>
            `
                : `
              <div style="font-size: 12.5px; color: var(--ink-muted); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                <span>Uses free Demo USDC from your connected header wallet.</span>
                <button type="button" id="sandbox-inspect-proto" class="source-cite-btn">View x402 Trace ↗</button>
              </div>
            `
            }
          </div>
        </wired-card>
      </section>

      <!-- 3 Audience Cards -->
      <section class="audience-section">
        <div class="flex-between flex-wrap" style="margin-bottom: 18px;">
          <div>
            <h2 style="font-size: 34px; margin-bottom: 4px;">Built for Three Sides of the Solana Economy</h2>
            <p style="color: var(--ink-muted); margin: 0;">One open <code>HTTP 402</code> rail serving human traders, autonomous MCP agents, and independent data builders.</p>
          </div>
          <span class="badge badge-ink mono">Zero Subscriptions · Zero Stripe Fees</span>
        </div>

        <div class="grid-3">
          <wired-card elevation="2">
            <div class="card-pad audience-card-inner">
              <div>
                <div class="flex-between" style="margin-bottom: 12px;">
                  <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="shield"></svg>
                  <span class="badge badge-mint mono">$0.10–$0.25/check</span>
                </div>
                <h3 style="font-size: 26px; margin-bottom: 8px;">Traders</h3>
                <p style="font-size: 14px; color: var(--ink-muted); margin-bottom: 0;">
                  Paste any Solana token mint before aping. Get instant CoinGecko liquidity depth, Top 10 holder concentration, and rug-risk citations without paying $99/mo for pro dashboards.
                </p>
              </div>
              <div>
                <wired-button class="js-go-explore" style="width: 100%; text-align: center;">
                  Browse Trader Checks
                </wired-button>
              </div>
            </div>
          </wired-card>

          <wired-card elevation="2">
            <div class="card-pad audience-card-inner">
              <div>
                <div class="flex-between" style="margin-bottom: 12px;">
                  <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="robot"></svg>
                  <span class="badge badge-gold mono">MCP + x402 Guardrails</span>
                </div>
                <h3 style="font-size: 26px; margin-bottom: 8px;">AI Trading Agents (MCP)</h3>
                <p style="font-size: 14px; color: var(--ink-muted); margin-bottom: 0;">
                  Agents programmatically pay $0.05 USDC for pre-trade swap guards and pool checks over <code>HTTP 402</code>—protected by hard per-call and daily spend-cap guardrails.
                </p>
              </div>
              <div>
                <wired-button class="js-go-inspector" style="width: 100%; text-align: center;">
                  Inspect x402 Protocol
                </wired-button>
              </div>
            </div>
          </wired-card>

          <wired-card elevation="2">
            <div class="card-pad audience-card-inner">
              <div>
                <div class="flex-between" style="margin-bottom: 12px;">
                  <svg class="sketch-icon" width="24" height="24" viewBox="0 0 20 20" data-sketch-icon="bolt"></svg>
                  <span class="badge badge-mint mono">95% Instant USDC</span>
                </div>
                <h3 style="font-size: 26px; margin-bottom: 8px;">Indie Builders</h3>
                <p style="font-size: 14px; color: var(--ink-muted); margin-bottom: 0;">
                  Monetize your CoinGecko prompts &amp; scripts in 60 seconds. Publish a hosted <code>payka.link</code> + Solana Blink and receive 95% of every USDC payment directly to your wallet.
                </p>
              </div>
              <div>
                <wired-button class="js-go-studio btn-gold" style="width: 100%; text-align: center;">
                  Open Seller Studio
                </wired-button>
              </div>
            </div>
          </wired-card>
        </div>
      </section>
    </div>
  `;

  // Draw Rough.js graphics & hydrate icons
  drawCoinSlot(container.querySelector('#sandbox-coin-slot'));
  drawGoldCoin(container.querySelector('#sandbox-coin-actor'), '25¢');
  hydrateSketchIcons(container);
  refreshWiredElements(container);
  annotateHero(container);

  // Wire navigation buttons
  container.querySelector('#home-explore-btn').addEventListener('click', () => {
    playClick();
    navigate('explore');
  });
  container.querySelector('#home-seller-btn').addEventListener('click', () => {
    playClick();
    navigate('seller-studio');
  });
  container.querySelector('.js-go-explore').addEventListener('click', () => {
    playClick();
    navigate('explore');
  });
  container.querySelector('.js-go-inspector').addEventListener('click', () => {
    playClick();
    navigate('inspector');
  });
  container.querySelector('.js-go-studio').addEventListener('click', () => {
    playClick();
    navigate('seller-studio');
  });

  const inspectBtn = container.querySelector('#sandbox-inspect-proto');
  if (inspectBtn) {
    inspectBtn.addEventListener('click', () => {
      playClick();
      navigate('inspector');
    });
  }

  // Sandbox token pill switching
  container.querySelectorAll('.js-sandbox-token').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (sandboxUnlocking) return;
      playClick();
      selectedSandboxMint = btn.getAttribute('data-mint');
      renderHomeView(container, navigate);
    });
  });

  // Sandbox Unlock Flow (Drop $0.25 USDC & Unlock)
  const executeSandboxUnlock = async () => {
    if (sandboxUnlocking) return;
    sandboxUnlocking = true;
    playCoinDrop();

    const coinEl = container.querySelector('#sandbox-coin-actor');
    const dropBtn = container.querySelector('#sandbox-drop-btn');
    if (coinEl) {
      coinEl.classList.remove('idle');
      coinEl.classList.add('dropping');
    }
    if (dropBtn) dropBtn.textContent = 'Settling Solana USDC Tx...';

    try {
      const challenge = await requestX402Challenge(rugTool, selectedSandboxMint);
      await new Promise((r) => setTimeout(r, 420));
      const settlement = await settleX402Payment(challenge, getState().wallet);
      const report = await fetchGroundedReport(rugTool, selectedSandboxMint, settlement);
      const trace = buildHttpTrace(challenge, settlement, report);

      recordUnlock({ tool: rugTool, report, settlement, trace });
      sandboxUnlockedReport = report;
      sandboxUnlocking = false;
      playUnlockSuccess();
      showToast(
        `Unlocked live ${report.token.symbol} report (${report.groundedProvider}) for $0.25 USDC!`,
        'mint'
      );
      renderHomeView(container, navigate);
    } catch (err) {
      sandboxUnlocking = false;
      playGuardrailAlert();
      showToast(err.message || 'Unlock failed.', 'coral');
      renderHomeView(container, navigate);
    }
  };

  container.querySelector('#sandbox-drop-btn').addEventListener('click', () => {
    if (sandboxUnlocking) return;
    const guard = evaluateGuardrails(rugTool.priceUsdc, getState());
    if (!guard.allowed) {
      if (guard.code === 'LOW_BALANCE' || guard.code === 'WALLET_NOT_CONNECTED') {
        playGuardrailAlert();
        showToast(guard.message, guard.code === 'WALLET_NOT_CONNECTED' ? 'gold' : 'coral');
        openWalletModal();
      } else {
        openSpendCapModal({
          tool: rugTool,
          reasonMessage: guard.message,
          onApproveOnce: executeSandboxUnlock,
        });
      }
      return;
    }
    executeSandboxUnlock();
  });

  const openFullBtn = container.querySelector('#sandbox-open-full-btn');
  if (openFullBtn && sandboxUnlockedReport) {
    openFullBtn.addEventListener('click', () => {
      playClick();
      navigate('tool-detail', {
        toolId: rugTool.id,
        mint: selectedSandboxMint,
        report: sandboxUnlockedReport,
      });
    });
  }
}
