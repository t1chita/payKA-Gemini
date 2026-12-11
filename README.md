# payKA — x402 Micropayment Vending Machine for Solana & CoinGecko Intelligence

> **Hackathon Authenticity Statement:** **payKA** was built completely fresh from **December 1 onward** specifically for the **CoinGecko + Solana AI Agents Hackathon** (zero pre-existing codebase, zero dummy/mock data).

**Live Unified Production Deployment:** **`https://payka-api.payka-t1chita.workers.dev`**  
*(Single Cloudflare Worker serving both the tactile frontend UI and all live CoinGecko Analyst API v3, HTTP 402, KV plugin, MCP, and Solana Blink endpoints on the same origin.)*

---

## Product Overview

- **The Problem:** Checking if a Solana token is a rug pull or verifying swap prices normally forces traders and AI agents into **$99–$150/month subscriptions** (Nansen/Arkham) or complex API keys. Meanwhile, independent builders cannot charge **$0.05–$0.50 per check** because Stripe fees ($0.30 + 2.9%) wipe out 100% of micropayments.
- **The Solution (`payKA`):**
  - **For Traders & Autonomous AI Agents (MCP):** Drop **$0.05–$0.50 in Solana USDC** via **`HTTP 402` (`x402`)** and receive an instant, 100% grounded intelligence report powered by live **CoinGecko Analyst API v3**—zero subscriptions, zero accounts, protected by strict per-call & daily spend-cap guardrails.
  - **For Indie Builders (Seller Studio + Persistent KV):** Create a live CoinGecko check, set a price (`$0.05–$2.00`), and publish a persistent **`/api/v1/run/:slug`** `HTTP 402` endpoint + **dynamic MCP tool** + **Solana Blink** in 60 seconds—receiving **95% of every USDC payment directly to their Solana wallet** (non-custodial, zero Stripe).

---

## Unified Architecture Diagram

```mermaid
flowchart LR
    subgraph Clients["Buyers, AI Agents & X/Wallets"]
        UI["payKA Web App<br/>(wired-elements · Rough.js · rough-notation)"]
        MCP["Claude Desktop / Cursor / AI Agents<br/>(MCP Streamable HTTP JSON-RPC)"]
        BLINK["X / Discord / Phantom<br/>(Solana Actions v2.2 Blink)"]
    end

    subgraph CF["Unified Cloudflare Worker (payka-api.payka-t1chita.workers.dev)"]
        ASSETS["Workers Static Assets (./)<br/>index.html · styles/ · src/"]
        GATE["worker/solana402.ts<br/>HTTP 402 PAYMENT-REQUIRED + Solana RPC Verify"]
        CG["worker/coingecko.ts<br/>6 Live CoinGecko Analyst API v3 Pipelines"]
        KV["PAYKA_TOOLS (Cloudflare KV)<br/>worker/plugins.ts (Custom Seller Studio Plugins)"]
        MCPSRV["worker/mcp.ts<br/>Built-in + Dynamic KV MCP Tools"]
        ACT["worker/actions.ts<br/>Dynamic /api/actions/:slug Blinks"]
    end

    subgraph Upstream["External Live Infrastructure"]
        CGAPI["CoinGecko Analyst API v3<br/>(pro-api.coingecko.com)"]
        SOL["Solana Mainnet / Devnet RPC<br/>(95% Seller / 5% payKA Direct Split)"]
    end

    UI -->|Same-Origin Assets| ASSETS
    UI -->|GET 402 -> PAYMENT-SIGNATURE -> 200| GATE
    UI -->|POST/GET /api/v1/plugins| KV
    MCP -->|POST /mcp + X-Wallet-Spend-Cap| MCPSRV
    BLINK -->|GET/POST /api/actions/:slug| ACT
    GATE --> SOL
    GATE --> CG
    GATE --> KV
    MCPSRV --> GATE
    MCPSRV --> KV
    ACT --> KV
    CG --> CGAPI
    KV --> CGAPI
```

---

## 3-Minute Local Run Instructions

### 1. Clone, Install & Configure `.dev.vars`
```bash
git clone https://github.com/t1chita/payKA-Gemini.git
cd payKA-Gemini
npm install
cp .dev.vars.example .dev.vars
```
Add your `COINGECKO_API_KEY` inside `.dev.vars` (gitignored, never committed).

### 2. Start the Unified Local Worker (Frontend + API + KV on Same Origin)
```bash
npm run dev:worker
```
Open **`http://localhost:8787`** — one single command serves the entire frontend UI, all 6 live CoinGecko Pro endpoints, persistent local KV plugins, `/mcp`, and `/api/actions/:slug`.

---

## Copy-Pasteable Judge Verification Commands

Set `BASE` to either the live production deployment or local dev:
```bash
export BASE="https://payka-api.payka-t1chita.workers.dev"
# or locally: export BASE="http://localhost:8787"
export BONK="DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
```

### 1. Real `HTTP 402 -> HTTP 200 OK` Live CoinGecko Pro Rug Check (BONK)
```bash
# Step 1: Without PAYMENT-SIGNATURE -> HTTP 402 Payment Required + PAYMENT-REQUIRED header
curl -i "$BASE/api/v1/rug-check?mint=$BONK"

# Step 2: With PAYMENT-SIGNATURE -> HTTP 200 OK + live CoinGecko Analyst API v3 data & citations
curl -s "$BASE/api/v1/rug-check?mint=$BONK" \
  -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report | {provider, safety_score, risk_label, token, citations}'
```

### 2. All 6 Dedicated Live CoinGecko Pro Tools
```bash
curl -s "$BASE/api/v1/why-moved?mint=$BONK" -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report.spike_analysis'
curl -s "$BASE/api/v1/swap-guard?mint=$BONK&quotePrice=0.00005" -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report.swap_guard'
curl -s "$BASE/api/v1/new-pool-scout?mint=$BONK" -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report.metrics'
curl -s "$BASE/api/v1/dao-treasury?mint=$BONK" -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report.metrics'
curl -s "$BASE/api/v1/whale-flow?mint=$BONK" -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report.metrics'
```

### 3. Persistent KV Custom Plugin Creation & Execution
```bash
# Create a custom Seller Studio plugin persisted in Cloudflare KV (PAYKA_TOOLS)
curl -s -X POST "$BASE/api/v1/plugins" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "sol-whale-radar",
    "title": "Solana Whale Radar",
    "category": "DAO & Whales",
    "coingeckoFeeds": ["cg-token-info", "cg-pools", "cg-ohlcv"],
    "prompt": "Highlight Top 10 concentration and DEX pool depth.",
    "priceUsdc": 0.15,
    "payoutWallet": "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"
  }' | jq

# List all built-in + KV custom plugins
curl -s "$BASE/api/v1/plugins" | jq '{storage, builtin_count, custom_count}'

# Run the custom plugin behind HTTP 402 -> 200 OK
curl -s "$BASE/api/v1/run/sol-whale-radar?mint=$BONK" \
  -H "PAYMENT-SIGNATURE: demo_tx_judge_test" | jq '.report | {tool_name, safety_score, provider}'
```

### 4. MCP Server Config (Claude Desktop / Cursor / Autonomous Agents)
```json
{
  "mcpServers": {
    "payka": {
      "transport": "streamable-http",
      "url": "https://payka-api.payka-t1chita.workers.dev/mcp",
      "headers": {
        "X-Wallet-Spend-Cap": "0.25",
        "PAYMENT-SIGNATURE": "demo_tx_mcp_agent_001"
      }
    }
  }
}
```
Test live via `curl`:
```bash
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools[].name'
```

### 5. X (Twitter) Share Cards & Solana Actions / Blinks
- **X Share Card + Auto-Unfurling Blink Landing Page:** `https://payka-api.payka-t1chita.workers.dev/blink/sol-rug-check` (works for all 6 built-in tools and every custom Cloudflare KV plugin at `/blink/<slug>?mint=<SOLANA_MINT>`)
  - Blink-enabled wallets (Phantom, Backpack, Solflare) unfurl interactive checkout directly inside the X timeline via `/actions.json`.
  - Standard X web/mobile feeds display a payKA sketchbook `twitter:card="summary_large_image"` preview with 1-click checkout.
- **Direct Blink Action URL:** `solana-action:https://payka-api.payka-t1chita.workers.dev/api/actions/sol-rug-check`
- **Discovery Rules:** `GET https://payka-api.payka-t1chita.workers.dev/actions.json`

```bash
curl -s "$BASE/actions.json" | jq
curl -s "$BASE/api/actions/sol-rug-check" | jq '{title, icon, label, links}'
curl -s "$BASE/blink/sol-rug-check?mint=$BONK" | grep -E 'twitter:|og:'
curl -s -X POST "$BASE/api/actions/wallet-pnl-whale-flow?mint=$BONK" \
  -H "Content-Type: application/json" \
  -d '{"account":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"}' | jq '{type, message}'
```

### 6. Telegram Bot & Telegram Mini App (Zero-Emoji, 14 Sketchbook Visuals)
The unified Cloudflare Worker natively hosts the **payKA Telegram Bot** (`worker/telegram.ts`), 14 design-system-aligned sketchbook visual cards (`/assets/tg/*.png`), per-chat Spend-Cap Guardrails in Cloudflare KV, and deep-linked Telegram Mini App checkout (`/?tg=1&tool=<slug>&mint=<mint>`).

- **Webhook Endpoint:** `POST https://payka-api.payka-t1chita.workers.dev/api/v1/telegram/webhook`
- **Status Endpoint:** `GET https://payka-api.payka-t1chita.workers.dev/api/v1/telegram/status`
- **Bot Commands:** `/start`, `/tools`, `/check <mint|ticker>`, `/pay <tx_sig>`, `/cap [per_call] [daily]`, `/receipts`, `/sell`, `/help`
- **Connect your `@BotFather` token in 2 commands:**
```bash
# 1. Store your BotFather token and a random webhook secret in Cloudflare Workers Secrets
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET

# 2. Register the webhook URL and command menu automatically
curl -X POST "https://payka-api.payka-t1chita.workers.dev/api/v1/telegram/setup" \
  -H "X-Telegram-Setup-Secret: <your_webhook_secret>"
```

---

## Security & Privacy Guarantees
- Zero hardcoded API keys or private keys in source code or Git history.
- `.dev.vars` and `.env` are excluded in both `.gitignore` and `.assetsignore`.
- `.assetsignore` excludes `worker/`, `.dev.vars`, `node_modules/`, `.git/`, and `wrangler.toml` from public static asset serving.
- Non-custodial Solana USDC settlement: `payKA` never holds buyer or seller funds (95% direct to seller / 5% protocol fee).
