/**
 * payKA — Explore Tools Marketplace View
 * Top Spend-Cap progress bar + search & category filters + 6 uniform CoinGecko tool cards
 * (plus any live endpoints published in Seller Studio).
 */

import { getState, setExploreFilters } from '../store.js';
import { evaluateGuardrails } from '../services/paymentService.js';
import { hydrateSketchIcons } from '../ui/roughGraphics.js';
import { clearAnnotations } from '../ui/annotations.js';
import { playClick, playGuardrailAlert } from '../ui/soundFX.js';
import {
  renderSpendCapBannerHtml,
  renderBackBarHtml,
  bindBackButton,
  refreshWiredElements,
  openSpendCapModal,
  openWalletModal,
  showToast,
  escapeHtml,
} from '../ui/components.js';

const CATEGORIES = [
  'All',
  'Safety & Rug Check',
  'Price & Trading',
  'DAO & Whales',
  'Community Built',
];

export function renderExploreView(container, navigate, goBack) {
  clearAnnotations();
  const state = getState();
  const { query, category } = state.exploreFilters;
  const normalizedQuery = query.trim().toLowerCase();

  const filteredTools = state.tools.filter((tool) => {
    const matchesCategory = category === 'All' || tool.category === category;
    const matchesQuery =
      !normalizedQuery ||
      tool.name.toLowerCase().includes(normalizedQuery) ||
      tool.description.toLowerCase().includes(normalizedQuery) ||
      tool.category.toLowerCase().includes(normalizedQuery);
    return matchesCategory && matchesQuery;
  });

  container.innerHTML = `
    <div class="view-enter">
      ${renderBackBarHtml()}

      <div class="view-header">
        <div>
          <h1 class="view-title">Explore CoinGecko Intelligence Tools</h1>
          <p class="view-subtitle">
            Pay per verified answer in Solana USDC via <code>HTTP 402</code>. Every metric cites live CoinGecko endpoints and settles 95% directly to the builder.
          </p>
        </div>
        <wired-button id="explore-build-btn" class="btn-gold" elevation="2">
          + List Your Endpoint
        </wired-button>
      </div>

      <!-- Top Spend-Cap Progress Banner -->
      ${renderSpendCapBannerHtml()}

      <!-- Search & Category Filters -->
      <div class="explore-controls">
        <div class="explore-search-wrap">
          <wired-input id="explore-search-input" placeholder="Search tools (e.g. rug check, MCP, treasury, whale)..." value="${escapeHtml(query)}"></wired-input>
        </div>
        <div class="flex-row flex-wrap">
          ${CATEGORIES.map(
            (cat) => `
              <button type="button" class="pill-btn js-cat-filter ${category === cat ? 'active' : ''}" data-category="${escapeHtml(cat)}">
                ${escapeHtml(cat)}
              </button>
            `
          ).join('')}
        </div>
      </div>

      <!-- Uniform Tool Cards Grid -->
      ${
        filteredTools.length === 0
          ? `
        <wired-card elevation="2">
          <div class="card-pad-lg" style="text-align: center;">
            <h3 style="font-size: 28px; margin-bottom: 8px;">No matching tools found</h3>
            <p style="color: var(--ink-muted); margin-bottom: 16px;">Try clearing your search filter or publish a custom CoinGecko tool in 60 seconds.</p>
            <wired-button id="explore-reset-filters" class="btn-mint">Reset Filters</wired-button>
          </div>
        </wired-card>
      `
          : `
        <div class="grid-3">
          ${filteredTools
            .map((tool) => {
              const exceedsCap = tool.priceUsdc > state.guardrails.perCallCap + 1e-9;
              const isPaused = Boolean(tool.paused);
              return `
              <div class="tool-card-wrap">
                <wired-card elevation="2">
                  <div class="card-pad tool-card-inner">
                    <div>
                      <div class="flex-between" style="margin-bottom: 10px; gap: 8px;">
                        <span class="badge ${tool.isCustomSellerTool ? 'badge-gold' : 'badge-mint'}">${escapeHtml(tool.badge || tool.category)}</span>
                        <span class="price-tag">$${tool.priceUsdc.toFixed(2)}</span>
                      </div>

                      <h3 style="font-size: 23px; margin-bottom: 8px; line-height: 1.2;">
                        ${escapeHtml(tool.name)}
                      </h3>

                      <p style="font-size: 13.5px; color: var(--ink-muted); margin-bottom: 12px;">
                        ${escapeHtml(tool.description)}
                      </p>

                      <div class="flex-row flex-wrap" style="gap: 6px; margin-bottom: 10px;">
                        ${tool.mcpReady ? `<span class="badge mono" style="font-size: 10.5px;">MCP Ready</span>` : ''}
                        ${
                          exceedsCap
                            ? `<span class="badge badge-coral mono" style="font-size: 10.5px;">⚠ Above $${state.guardrails.perCallCap.toFixed(2)} Cap</span>`
                            : `<span class="badge badge-mint mono" style="font-size: 10.5px;">✓ Within Cap</span>`
                        }
                        ${isPaused ? `<span class="badge badge-gold mono" style="font-size: 10.5px;">Paused</span>` : ''}
                      </div>
                    </div>

                    <div>
                      <div class="tool-meta-row">
                        <span class="mono">95% → ${escapeHtml(tool.sellerWallet)}</span>
                        <span class="mono">${tool.callsCount} unlocks · ${tool.lastLatencyMs ? `${tool.lastLatencyMs}ms` : 'Live Pro API'}</span>
                      </div>

                      <div class="flex-row" style="margin-top: 12px;">
                        <wired-button
                          class="js-open-tool ${exceedsCap ? 'btn-gold' : 'btn-mint'}"
                          data-tool-id="${tool.id}"
                          style="flex: 1; text-align: center;"
                        >
                          ${exceedsCap ? 'Unlock (Cap Check)' : 'Open & Unlock →'}
                        </wired-button>
                      </div>
                    </div>
                  </div>
                </wired-card>
              </div>
            `;
            })
            .join('')}
        </div>
      `
      }
    </div>
  `;

  hydrateSketchIcons(container);
  refreshWiredElements(container);
  bindBackButton(container, goBack);

  // Wire "Edit Guardrails" button inside Spend-Cap banner
  const editGuardBtn = container.querySelector('.js-open-guardrails-tab');
  if (editGuardBtn) {
    editGuardBtn.addEventListener('click', () => {
      playClick();
      navigate('dashboard');
    });
  }

  container.querySelector('#explore-build-btn').addEventListener('click', () => {
    playClick();
    navigate('seller-studio');
  });

  // Wire search input cleanly without losing focus unnecessarily
  const searchInput = container.querySelector('#explore-search-input');
  let searchTimer = null;
  searchInput.addEventListener('input', (e) => {
    const val = e.target.value ?? '';
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      setExploreFilters({ query: val });
      renderExploreView(container, navigate, goBack);
      const nextInput = container.querySelector('#explore-search-input');
      if (nextInput) nextInput.focus();
    }, 200);
  });

  // Wire category pills
  container.querySelectorAll('.js-cat-filter').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClick();
      setExploreFilters({ category: btn.getAttribute('data-category') });
      renderExploreView(container, navigate, goBack);
    });
  });

  const resetBtn = container.querySelector('#explore-reset-filters');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      playClick();
      setExploreFilters({ query: '', category: 'All' });
      renderExploreView(container, navigate, goBack);
    });
  }

  // Wire tool open/unlock clicks (enforces Spend-Cap Guardrail Modal for $0.50 Squads DAO Audit when cap is $0.25)
  container.querySelectorAll('.js-open-tool').forEach((btn) => {
    btn.addEventListener('click', () => {
      const toolId = btn.getAttribute('data-tool-id');
      const tool = state.tools.find((t) => t.id === toolId);
      if (!tool) return;

      if (tool.paused) {
        playGuardrailAlert();
        showToast(`"${tool.name}" is currently paused by its seller.`, 'gold');
        return;
      }

      const guard = evaluateGuardrails(tool.priceUsdc, getState());
      if (!guard.allowed && guard.code === 'PER_CALL_CAP') {
        openSpendCapModal({
          tool,
          reasonMessage: guard.message,
          onApproveOnce: () => {
            navigate('tool-detail', {
              toolId: tool.id,
              report: null,
              autoApprovedOnce: true,
            });
          },
        });
        return;
      }

      if (!guard.allowed && guard.code === 'LOW_BALANCE') {
        playGuardrailAlert();
        showToast(guard.message, 'coral');
        openWalletModal();
        return;
      }

      playClick();
      navigate('tool-detail', { toolId: tool.id, report: null });
    });
  });
}
