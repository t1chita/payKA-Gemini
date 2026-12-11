/**
 * payKA — Seller Studio View
 * 60-second 3-step x402 Endpoint + Solana Blink Creator.
 * Publishes live into store.js (immediately visible in Explore Tools & My Unlocks & Cap).
 */

import { getState, publishSellerTool } from '../store.js';
import { createRemotePlugin } from '../services/paymentService.js';
import { hydrateSketchIcons } from '../ui/roughGraphics.js';
import { clearAnnotations } from '../ui/annotations.js';
import { playClick, playUnlockSuccess, playGuardrailAlert } from '../ui/soundFX.js';
import {
  renderBackBarHtml,
  bindBackButton,
  buildXShareIntentUrl,
  renderPlugAndPlayHtml,
  bindPlugAndPlay,
  refreshWiredElements,
  showToast,
  copyToClipboard,
  escapeHtml,
} from '../ui/components.js';

const COINGECKO_DATA_FEEDS = [
  {
    id: 'cg-token-info',
    label: 'Token Security & Top 10 Holders',
    endpoint: '/onchain/networks/solana/tokens/{mint}',
    checked: true,
  },
  {
    id: 'cg-pools',
    label: 'DEX Pool Liquidity & Slippage',
    endpoint: '/onchain/networks/solana/tokens/{mint}/pools',
    checked: true,
  },
  {
    id: 'cg-ohlcv',
    label: '7-Day OHLCV Price History',
    endpoint: '/onchain/networks/solana/tokens/{mint}/ohlcv/day',
    checked: true,
  },
  {
    id: 'cg-markets',
    label: '24h Market Cap & Volume Feed',
    endpoint: '/coins/markets?vs_currency=usd',
    checked: false,
  },
  {
    id: 'cg-new-pools',
    label: 'Solana New Pool Launch Scanner',
    endpoint: '/onchain/networks/solana/new_pools',
    checked: false,
  },
  {
    id: 'cg-simple-price',
    label: 'Real-Time Spot Price Spread',
    endpoint: '/simple/token_price/solana',
    checked: false,
  },
];

const draft = {
  name: '',
  slug: '',
  category: 'Safety & Rug Check',
  description: '',
  prompt: '',
  priceUsdc: '0.25',
  payoutWallet: '',
  selectedFeedIds: ['cg-token-info', 'cg-pools', 'cg-ohlcv'],
};

function slugify(str) {
  return (str || 'my-endpoint')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-endpoint';
}

export function renderSellerStudioView(container, navigate, goBack) {
  clearAnnotations();
  const state = getState();
  // P0-6: Only pre-fill payoutWallet with a real connected full Solana public key (never a truncated placeholder)
  if (!draft.payoutWallet && state.wallet.connectedReal && state.wallet.fullAddress) {
    draft.payoutWallet = state.wallet.fullAddress;
  }

  const numericPrice = Math.min(2.0, Math.max(0.05, Number(draft.priceUsdc) || 0.25));
  const sellerGets = (numericPrice * 0.95).toFixed(4);
  const paykaFee = (numericPrice * 0.05).toFixed(4);
  const cleanSlug = slugify(draft.slug);
  const workerOrigin = (state.workerBaseUrl || window.location.origin).replace(/\/+$/, '');
  const shareUrl = `${workerOrigin}/blink/${cleanSlug}`;

  container.innerHTML = `
    <div class="view-enter">
      ${renderBackBarHtml()}

      <div class="view-header">
        <div>
          <h1 class="view-title">Seller Studio — Launch in 60 Seconds</h1>
          <p class="view-subtitle">
            Turn any CoinGecko intelligence prompt into a monetized <code>HTTP 402</code> endpoint + <strong>Solana Blink</strong>. Receive <strong>95% of every USDC payment directly to your wallet</strong>—zero Stripe fees.
          </p>
        </div>
        <span class="badge badge-gold mono" style="font-size: 12.5px;">Non-Custodial · 95% Direct Payout</span>
      </div>

      <div class="grid-studio">
        <!-- Left: 3-Step Form -->
        <wired-card elevation="2" style="overflow: visible;">
          <div class="card-pad-lg stack-lg">
            <!-- Step 1 -->
            <div>
              <div class="studio-step-label">
                <span class="step-num-circle">1</span>
                <span>Name &amp; Category</span>
              </div>

              <div class="grid-2" style="gap: 14px; margin-bottom: 12px;">
                <div class="form-field">
                  <label class="form-label">Endpoint Name</label>
                  <wired-input id="studio-name" value="${escapeHtml(draft.name)}" placeholder="e.g. Solana Whale Exit Radar"></wired-input>
                </div>
                <div class="form-field">
                  <label class="form-label">Custom payka.link Slug</label>
                  <wired-input id="studio-slug" class="mono-input" value="${escapeHtml(draft.slug)}" placeholder="sol-rug-check"></wired-input>
                </div>
              </div>

              <div class="grid-2" style="gap: 14px;">
                <div class="form-field">
                  <label class="form-label">Marketplace Category</label>
                  <wired-combo id="studio-category" selected="${escapeHtml(draft.category)}">
                    <wired-item value="Safety & Rug Check">Safety &amp; Rug Check</wired-item>
                    <wired-item value="Price & Trading">Price &amp; Trading</wired-item>
                    <wired-item value="DAO & Whales">DAO &amp; Whales</wired-item>
                    <wired-item value="Community Built">Community Built</wired-item>
                  </wired-combo>
                </div>
                <div class="form-field">
                  <label class="form-label">Short Description</label>
                  <wired-input id="studio-desc" value="${escapeHtml(draft.description)}" placeholder="What verified answer does buyers get?"></wired-input>
                </div>
              </div>
            </div>

            <wired-divider></wired-divider>

            <!-- Step 2 -->
            <div>
              <div class="studio-step-label">
                <span class="step-num-circle">2</span>
                <span>CoinGecko Data Sources (Grounded Citations)</span>
              </div>
              <div class="checkbox-grid">
                ${COINGECKO_DATA_FEEDS.map((feed) => {
                  const isChecked = draft.selectedFeedIds.includes(feed.id);
                  return `
                    <div style="padding: 8px 10px; border: 1.5px solid var(--border-ink); border-radius: 6px; background: var(--bg-canvas);">
                      <wired-checkbox class="js-studio-feed" data-feed-id="${feed.id}" ${isChecked ? 'checked' : ''}>
                        ${escapeHtml(feed.label)}
                      </wired-checkbox>
                      <div class="mono" style="font-size: 10.5px; color: var(--ink-muted); margin-top: 2px; padding-left: 28px;">
                        ${escapeHtml(feed.endpoint)}
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>

            <wired-divider></wired-divider>

            <!-- Step 3 -->
            <div>
              <div class="studio-step-label">
                <span class="step-num-circle">3</span>
                <span>Analyst Prompt, Price &amp; Solana Payout Wallet</span>
              </div>

              <div class="form-field" style="margin-bottom: 14px;">
                <label class="form-label">Grounded Analysis Prompt</label>
                <wired-textarea id="studio-prompt" rows="3" value="${escapeHtml(draft.prompt)}" placeholder="Instruct how to synthesize the selected CoinGecko fields..."></wired-textarea>
              </div>

              <div class="grid-2" style="gap: 14px;">
                <div class="form-field">
                  <label class="form-label">Price per Call (USDC: $0.05 – $2.00)</label>
                  <wired-input id="studio-price" class="mono-input" type="number" step="0.05" min="0.05" max="2.00" value="${escapeHtml(draft.priceUsdc)}"></wired-input>
                </div>
                <div class="form-field">
                  <label class="form-label">Solana Payout Wallet (Full Base58 Public Key — 95% Direct)</label>
                  <wired-input id="studio-wallet" class="mono-input" value="${escapeHtml(draft.payoutWallet)}" placeholder="Full 32-44 char Solana wallet address..."></wired-input>
                </div>
              </div>
            </div>

            <div class="flex-between flex-wrap" style="padding-top: 6px;">
              <span style="font-size: 12.5px; color: var(--ink-muted);">
                Publishing immediately lists your tool in <strong>Explore Tools</strong> &amp; <strong>My Unlocks &amp; Cap</strong>.
              </span>
              <wired-button id="studio-publish-btn" class="btn-mint" elevation="2" style="font-size: 15px;">
                Publish Endpoint &amp; Blink Live →
              </wired-button>
            </div>
          </div>
        </wired-card>

        <!-- Right: Live Shareable payka.link + Interactive Solana Blink Preview -->
        <div class="stack-lg">
          <wired-card elevation="2">
            <div class="card-pad stack-md">
              <div class="flex-between">
                <strong style="font-family: var(--font-display); font-size: 24px;">Live payka.link Gate</strong>
                <span class="badge badge-mint mono">HTTP 402 Ready</span>
              </div>

              <div class="share-link-bar">
                <span id="preview-share-url">${escapeHtml(shareUrl)}</span>
                <wired-button id="studio-copy-link" style="font-size: 11.5px;">Copy</wired-button>
              </div>

              <!-- Non-custodial 95% Payout Box -->
              <div style="padding: 12px 14px; border: 2px solid var(--mint-accent); background: var(--mint-fill); border-radius: 8px;">
                <div class="flex-row" style="margin-bottom: 6px;">
                  <svg class="sketch-icon" width="20" height="20" viewBox="0 0 20 20" data-sketch-icon="coin"></svg>
                  <strong style="color: var(--mint-accent);">Non-Custodial 95% Seller Payout</strong>
                </div>
                <div class="flex-between mono" style="font-size: 12.5px;">
                  <span>You receive directly:</span>
                  <strong id="preview-seller-gets">$${sellerGets} USDC (95%)</strong>
                </div>
                <div class="flex-between mono" style="font-size: 12px; color: var(--ink-muted); margin-top: 3px;">
                  <span>payKA fee (5%) · $0 Stripe fee:</span>
                  <span id="preview-payka-fee">$${paykaFee} USDC</span>
                </div>
                <div style="font-size: 11.5px; color: var(--ink-muted); margin-top: 6px;">
                  Settled directly to <strong class="mono" id="preview-wallet">${escapeHtml(draft.payoutWallet)}</strong> on Solana.
                </div>
              </div>
            </div>
          </wired-card>

          <!-- Interactive Solana Blink Preview Card -->
          <wired-card elevation="2">
            <div class="card-pad stack-md">
              <div class="flex-between">
                <strong style="font-family: var(--font-display); font-size: 24px;">Solana Blink Preview</strong>
                <span class="badge badge-gold mono">X / dial.to Action</span>
              </div>

              <div class="blink-preview-card">
                <div class="blink-banner">
                  <div class="flex-between" style="margin-bottom: 8px;">
                    <span class="mono" style="font-size: 11px; color: #FFD166;">SOLANA BLINK · payKA x402</span>
                    <span id="blink-price-badge" class="mono" style="font-size: 11.5px; font-weight: 700; background: #14F195; color: #1A1A1A; padding: 2px 8px; border-radius: 999px;">
                      $${numericPrice.toFixed(2)} USDC
                    </span>
                  </div>
                  <div id="blink-title" style="font-family: var(--font-display); font-size: 24px; line-height: 1.15;">
                    ${escapeHtml(draft.name || 'Your payKA Endpoint')}
                  </div>
                  <div id="blink-url-sub" class="mono" style="font-size: 11px; color: #A1A1AA; margin-top: 4px; word-break: break-all;">
                    ${escapeHtml(shareUrl)}
                  </div>
                </div>
                <div class="blink-body stack-sm">
                  <p id="blink-desc" style="font-size: 13px; color: var(--ink-muted); margin: 0;">
                    ${escapeHtml(draft.description || 'Enter a description on the left to preview your live Solana Blink card.')}
                  </p>
                  <div class="flex-row flex-wrap" style="gap: 6px; margin: 4px 0;">
                    <span class="badge badge-mint mono" style="font-size: 10.5px;">CoinGecko Grounded</span>
                    <span class="badge mono" style="font-size: 10.5px;" id="blink-feed-count">${draft.selectedFeedIds.length} API Feeds</span>
                  </div>
                  <div class="flex-row" style="gap: 8px; margin-top: 4px;">
                    <wired-button id="blink-test-btn" class="btn-gold" style="flex: 1; text-align: center;">
                      Pay $${numericPrice.toFixed(2)} USDC &amp; Run Check
                    </wired-button>
                    <wired-button id="blink-share-x-btn" class="btn-ink" style="text-align: center;">
                      Post on X
                    </wired-button>
                  </div>
                </div>
              </div>
            </div>
          </wired-card>
        </div>
      </div>

      <!-- 30-Second Plug & Play Integration Panel -->
      ${renderPlugAndPlayHtml({ slug: cleanSlug })}
    </div>
  `;

  hydrateSketchIcons(container);
  refreshWiredElements(container);
  bindBackButton(container, goBack);
  bindPlugAndPlay(container);

  // Helper to live-sync right preview cards without full view re-render
  const syncLivePreview = () => {
    const p = Math.min(2.0, Math.max(0.05, Number(draft.priceUsdc) || 0.25));
    const slug = slugify(draft.slug);
    const origin = (getState().workerBaseUrl || window.location.origin).replace(/\/+$/, '');
    const url = `${origin}/blink/${slug}`;

    const setText = (sel, txt) => {
      const el = container.querySelector(sel);
      if (el) el.textContent = txt;
    };

    setText('#preview-share-url', url);
    setText('#preview-seller-gets', `$${(p * 0.95).toFixed(4)} USDC (95%)`);
    setText('#preview-payka-fee', `$${(p * 0.05).toFixed(4)} USDC`);
    setText('#preview-wallet', draft.payoutWallet || 'Enter full Solana wallet address');
    setText('#blink-price-badge', `$${p.toFixed(2)} USDC`);
    setText('#blink-title', draft.name || 'Untitled payKA Endpoint');
    setText('#blink-url-sub', url);
    setText('#blink-desc', draft.description || 'CoinGecko-grounded Solana intelligence.');
    setText('#blink-feed-count', `${draft.selectedFeedIds.length} API Feeds`);

    const blinkBtn = container.querySelector('#blink-test-btn');
    if (blinkBtn) blinkBtn.textContent = `Pay $${p.toFixed(2)} USDC & Run Check`;
  };

  // Input listeners
  container.querySelector('#studio-name').addEventListener('input', (e) => {
    draft.name = e.target.value || '';
    draft.slug = slugify(draft.name);
    const slugEl = container.querySelector('#studio-slug');
    if (slugEl) slugEl.value = draft.slug;
    syncLivePreview();
  });

  container.querySelector('#studio-slug').addEventListener('input', (e) => {
    draft.slug = e.target.value || '';
    syncLivePreview();
  });

  const categoryCombo = container.querySelector('#studio-category');
  const rerenderComboItems = () => {
    requestAnimationFrame(() => {
      categoryCombo.querySelectorAll('wired-item').forEach((item) => {
        item.classList.add('wired-rendered');
        if (typeof item.wiredRender === 'function') {
          item.wiredRender(true);
        }
      });
    });
  };
  categoryCombo.addEventListener('click', rerenderComboItems);
  categoryCombo.addEventListener('keydown', rerenderComboItems);
  categoryCombo.addEventListener('selected', (e) => {
    playClick();
    const sel = e.detail?.selected;
    draft.category = typeof sel === 'object' ? sel.value || sel.text : sel || 'Community Built';
  });

  container.querySelector('#studio-desc').addEventListener('input', (e) => {
    draft.description = e.target.value || '';
    syncLivePreview();
  });

  container.querySelector('#studio-prompt').addEventListener('input', (e) => {
    draft.prompt = e.target.value || '';
  });

  container.querySelector('#studio-price').addEventListener('input', (e) => {
    draft.priceUsdc = e.target.value || '0.25';
    syncLivePreview();
  });

  container.querySelector('#studio-wallet').addEventListener('input', (e) => {
    draft.payoutWallet = e.target.value || '';
    syncLivePreview();
  });

  container.querySelectorAll('.js-studio-feed').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      playClick();
      const feedId = cb.getAttribute('data-feed-id');
      const isChecked = e.detail?.checked ?? cb.checked;
      if (isChecked) {
        if (!draft.selectedFeedIds.includes(feedId)) draft.selectedFeedIds.push(feedId);
      } else {
        draft.selectedFeedIds = draft.selectedFeedIds.filter((id) => id !== feedId);
      }
      syncLivePreview();
    });
  });

  container.querySelector('#studio-copy-link').addEventListener('click', () => {
    const origin = (getState().workerBaseUrl || window.location.origin).replace(/\/+$/, '');
    const url = `${origin}/blink/${slugify(draft.slug)}`;
    copyToClipboard(url, `Copied X Blink URL (${url})!`);
  });

  container.querySelector('#blink-test-btn').addEventListener('click', () => {
    playClick();
    showToast(
      `Solana Blink preview ready. Publish below to activate /blink/${slugify(draft.slug)}.`,
      'gold'
    );
  });

  container.querySelector('#blink-share-x-btn').addEventListener('click', () => {
    playClick();
    const xUrl = buildXShareIntentUrl({
      baseUrl: getState().workerBaseUrl || window.location.origin,
      slug: slugify(draft.slug),
      title: draft.name || 'payKA Onchain Check',
      priceUsdc: Math.min(2.0, Math.max(0.05, Number(draft.priceUsdc) || 0.25)),
    });
    window.open(xUrl, '_blank', 'noopener,noreferrer');
  });

  // Publish live into Cloudflare KV (PAYKA_TOOLS) via POST /api/v1/plugins
  const publishBtn = container.querySelector('#studio-publish-btn');
  publishBtn.addEventListener('click', async () => {
    const nameVal = (container.querySelector('#studio-name')?.value || draft.name).trim();
    const slugVal = (container.querySelector('#studio-slug')?.value || draft.slug).trim();
    const descVal = (container.querySelector('#studio-desc')?.value || draft.description).trim();
    const promptVal = (container.querySelector('#studio-prompt')?.value || draft.prompt).trim();
    const priceNum = Number(container.querySelector('#studio-price')?.value || draft.priceUsdc);
    const walletVal = (container.querySelector('#studio-wallet')?.value || draft.payoutWallet).trim();

    if (!nameVal) {
      playGuardrailAlert();
      showToast('Please enter a name for your endpoint.', 'coral');
      return;
    }

    if (Number.isNaN(priceNum) || priceNum < 0.05 || priceNum > 2.0) {
      playGuardrailAlert();
      showToast('Price must be between $0.05 and $2.00 USDC.', 'coral');
      return;
    }

    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(walletVal)) {
      playGuardrailAlert();
      showToast('Enter a valid full Base58 Solana payout wallet address (32-44 chars).', 'coral');
      return;
    }

    const chosenFeeds = COINGECKO_DATA_FEEDS.filter((f) =>
      draft.selectedFeedIds.includes(f.id)
    );

    if (chosenFeeds.length === 0) {
      playGuardrailAlert();
      showToast('Select at least one CoinGecko data source.', 'coral');
      return;
    }

    publishBtn.textContent = 'Saving to Cloudflare KV...';

    try {
      const apiRes = await createRemotePlugin({
        slug: slugify(slugVal || nameVal),
        title: nameVal,
        category: draft.category,
        description: descVal,
        coingeckoFeeds: chosenFeeds.map((f) => f.id),
        prompt: promptVal,
        priceUsdc: priceNum,
        payoutWallet: walletVal,
      });

      const created = publishSellerTool(apiRes.plugin);
      playUnlockSuccess();
      showToast(
        `Saved "${created.title}" to Cloudflare KV! Live at /api/v1/run/${created.slug}, MCP & Solana Blink.`,
        'mint',
        4800
      );

      // Clear draft after successful publish
      draft.name = '';
      draft.slug = '';
      draft.description = '';
      draft.prompt = '';

      navigate('explore');
    } catch (err) {
      publishBtn.textContent = 'Publish Endpoint & Blink Live →';
      playGuardrailAlert();
      showToast(err.message || 'Could not publish plugin to KV.', 'coral');
    }
  });
}
