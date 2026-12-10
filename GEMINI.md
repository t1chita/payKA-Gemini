# GEMINI.md — Persistent Project Rules (`payKA-Gemini`)

## 1. Identity & Core Product Rules
- **Brand Name:** Always spell it **`payKA`** (never `Tetri`, `PayKA`, or `payKA Pay`).
- **Product Concept:** A plug-and-play micropayment "vending machine" for live crypto & market intelligence (built for the **CoinGecko + Solana AI Agents Hackathon**). Buyers and AI agents pay **$0.05–$2.00 in Solana USDC** per verified answer via **x402 (`HTTP 402 Payment Required`)** instead of $99/mo subscriptions.
- **Non-Custodial Rule:** payKA never holds user funds. Solana USDC settles directly from buyer wallet to seller wallet (95% seller / 5% platform fee). Always show direct wallet settlement (e.g., *"Settled directly to 7xKX...9mPq"*).
- **100% Grounded Data:** Every price, liquidity figure, holder %, or risk score MUST map to structured CoinGecko API fields with clickable source endpoint & timestamp citations. Never fabricate financial figures.
- **Zero Leaked Secrets:** Never hardcode `COINGECKO_API_KEY` or private keys in frontend files or Git commits. Use `.env.example` and server-side secrets.

---

## 2. Mandatory UI & Visual System (`rough-stuff` Trilogy)
Every screen, modal, and component MUST strictly use these three libraries loaded via `unpkg.com` ES modules:
1. **`wired-elements`** (`https://unpkg.com`): `<wired-card>`, `<wired-button>`, `<wired-input>`, `<wired-textarea>`, `<wired-tabs>`, `<wired-tab>`, `<wired-checkbox>`, `<wired-combo>`, `<wired-progress>`, `<wired-spinner>`, `<wired-divider>`, `<wired-dialog>`.
2. **`rough-notation`** (`https://unpkg.com`): Animated ink `annotate()` and `annotationGroup()` callouts (`highlight`, `circle`, `underline`, `crossed-off`, `bracket`, `box`). Always wrap inline targets in `<span>` and call `.hide()` then `.show()` on re-render so SVG overlays never duplicate.
3. **`Rough.js`** (`https://unpkg.com`): Procedural `rough.svg()` hachure safety gauges, 7d CoinGecko sparklines, coin-drop slot graphics, protocol flow arrows, and `20px × 20px` sketchy SVG icons.

### Design Tokens & Layout Invariants
- **Canvas & Surfaces:** Warm paper background (`#FAF8F5`), pure white cards (`#FFFFFF`) with `2px solid #1A1A1A` borders and `3px 3px 0px #1A1A1A` offset shadows.
- **Semantic Colors:**
  - Mint Unlocked / Success (`200 OK`): `#D8F8E8` fill + `#0D9488` accent
  - Gold Price / Seller / Warning: `#FFF3B0` fill + `#D97706` accent
  - Coral Paywall (`HTTP 402`) / Error: `#FFE3E3` fill + `#DC2626` accent
- **Typography:** `Inter` for all body copy, labels, and data; `JetBrains Mono` for USDC prices, Solana addresses, and HTTP headers; `Patrick Hand` *only* for the **payKA** logo and major headings.
- **Persistent Shell:** Centered `1200px` max-width container (`1440px` desktop layout) with an identical persistent top header (`76px`: logo + tabs + spend-cap pill + Web Audio sound toggle + wallet button) and bottom footer (`56px`) across every view.

---

## 3. Clean Modular Architecture (`payKA-Gemini/`)
Keep state, data adapters, UI helpers, and views strictly decoupled so mock demo services can be swapped for live Cloudflare Worker + CoinGecko API routes with zero UI rewrites:
- `index.html` — App shell, Google Fonts, persistent header/footer, modal roots
- `styles/` — `tokens.css`, `layout.css`, `animations.css`
- `src/store.js` — Reactive state store (wallet balance, spend caps, tools, unlock receipts, HTTP trace)
- `src/services/` — `paymentService.js` (`x402` challenge/verify) & `coingeckoService.js` (grounded data + citations)
- `src/ui/` — `roughGraphics.js`, `annotations.js`, `soundFX.js` (Web Audio API synth), `components.js` (toasts/modals)
- `src/views/` — `homeView.js`, `exploreView.js`, `toolDetailView.js`, `sellerStudioView.js`, `dashboardView.js`, `inspectorView.js`

---

## 4. Execution & Browser Verification Protocol
- **No Placeholders:** Write complete, runnable code with zero `TODO` comments or truncated demo datasets.
- **Local HTTP Server Required:** ES modules fail over `file://`. Always verify using a local server (`python3 -m http.server 8080` or `npx serve .`) at `http://localhost:8080`.
- **Self-Check Before Finishing:** Open the running app in the browser, verify zero console errors, confirm `<wired-*>` custom elements upgrade properly, and test all tabs, the `402 → 200` unlock sequence, the Spend-Cap Guardrail modal, Seller Studio publishing, and the SoundFX mute toggle.
