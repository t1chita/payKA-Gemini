/**
 * payKA — Streamable HTTP / JSON-RPC 2.0 MCP Server Endpoint (`POST /mcp`)
 *
 * Exposes all 6 built-in live CoinGecko Pro x402 tools:
 *  - `payka_rug_check`      ($0.25 USDC)
 *  - `payka_why_moved`      ($0.10 USDC)
 *  - `payka_swap_guard`     ($0.05 USDC)
 *  - `payka_new_pool_scout` ($0.15 USDC)
 *  - `payka_dao_treasury`   ($0.50 USDC)
 *  - `payka_whale_flow`     ($0.20 USDC)
 * PLUS dynamically registers every active KV-stored custom Seller Studio plugin as
 * `payka_plugin_<slug_underscored>` and forwards its creator's analyst prompt!
 */

import {
  getRugCheckReport,
  getWhyMovedReport,
  getSwapGuardReport,
  getNewPoolScoutReport,
  getDaoTreasuryAuditReport,
  getWhaleFlowReport,
} from './coingecko';
import {
  listCustomPlugins,
  getCustomPluginBySlug,
  runCustomPluginReport,
  PaykaPluginRecord,
} from './plugins';
import {
  WorkerEnv,
  jsonResponse,
  extractPaymentSignature,
  verifyPaymentSignature,
  DEFAULT_SELLER_WALLET,
} from './solana402';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

const BUILTIN_MCP_TOOLS = [
  {
    name: 'payka_rug_check',
    description:
      'Run a grounded Solana token due-diligence & rug check via CoinGecko Analyst API (liquidity, Top 10 holders, mint/freeze authorities, 0-100 safety score). Price: $0.25 USDC (x402).',
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58, e.g. DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 for BONK)',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_* when local demo mode is enabled). Can also be sent via PAYMENT-SIGNATURE HTTP header.',
        },
      },
      required: ['mint'],
    },
  },
  {
    name: 'payka_why_moved',
    description:
      'Explain why a Solana token pumped or dumped using live CoinGecko 1h/6h/24h price deltas, pool volume surges, and recent DEX buy/sell trade ratios. Price: $0.10 USDC (x402).',
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58)',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_*)',
        },
      },
      required: ['mint'],
    },
  },
  {
    name: 'payka_swap_guard',
    description:
      'Pre-trade swap safety check for AI trading agents: compares a proposed DEX quotePrice (USD) against live CoinGecko spot price and pool liquidity, returning SAFE or BLOCKED. Price: $0.05 USDC (x402).',
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58)',
        },
        quote_price: {
          type: 'number',
          description: 'Proposed swap execution price in USD to validate against CoinGecko live spot price',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_*)',
        },
      },
      required: ['mint'],
    },
  },
  {
    name: 'payka_new_pool_scout',
    description:
      'Screen freshly launched Solana DEX pools via live CoinGecko /new_pools alongside target token pool age, reserve depth, and authority flags. Price: $0.15 USDC (x402).',
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58)',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_*)',
        },
      },
      required: ['mint'],
    },
  },
  {
    name: 'payka_dao_treasury',
    description:
      'Deep Squads DAO treasury & liquidity stress audit combining CoinGecko /coins/{id} market depth, FDV/mcap ratio, 7-day realized OHLCV volatility, and modeled exit slippage. Price: $0.50 USDC (x402 — triggers $0.25 spend-cap guardrails).',
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58)',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_*)',
        },
      },
      required: ['mint'],
    },
  },
  {
    name: 'payka_whale_flow',
    description:
      'Aggregate live >$1,000 Solana DEX whale swaps (buy vs sell USD flow, unique wallets, largest live trade) and ranked Top 10 holder balances via CoinGecko Analyst API. Price: $0.20 USDC (x402).',
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58)',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_*)',
        },
      },
      required: ['mint'],
    },
  },
];

const BUILTIN_PRICES: Record<string, number> = {
  payka_rug_check: 0.25,
  payka_why_moved: 0.1,
  payka_swap_guard: 0.05,
  payka_new_pool_scout: 0.15,
  payka_dao_treasury: 0.5,
  payka_whale_flow: 0.2,
};

function customPluginToMcpTool(plugin: PaykaPluginRecord) {
  return {
    name: `payka_plugin_${plugin.slug.replace(/-/g, '_')}`,
    description: `${plugin.title} — ${plugin.description} Price: $${plugin.priceUsdc.toFixed(2)} USDC (95% direct to ${plugin.sellerWallet}).`,
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          description: 'Solana SPL token mint address (Base58)',
        },
        payment_signature: {
          type: 'string',
          description: 'Solana USDC tx signature (or demo_tx_*)',
        },
      },
      required: ['mint'],
    },
  };
}

function rpcResult(id: string | number | null | undefined, result: unknown): Response {
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, result }, 200);
}

function rpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown
): Response {
  return jsonResponse(
    {
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    },
    200
  );
}

export async function handleMcpRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const customPlugins = (await listCustomPlugins(env)).filter((p) => !p.paused);
  const allTools = [...BUILTIN_MCP_TOOLS, ...customPlugins.map(customPluginToMcpTool)];

  if (request.method === 'GET') {
    return jsonResponse({
      name: 'payka-mcp-server',
      version: '1.2.0',
      protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
      payment_protocol: 'x402 (Solana USDC, 95% non-custodial seller split)',
      builtin_tools_count: BUILTIN_MCP_TOOLS.length,
      dynamic_kv_plugins: customPlugins.length,
      tools: allTools.map((t) => ({ name: t.name })),
      usage: 'POST JSON-RPC 2.0 requests (initialize, tools/list, tools/call) to /mcp',
    });
  }

  let rpc: JsonRpcRequest;
  try {
    rpc = (await request.json()) as JsonRpcRequest;
  } catch {
    return rpcError(null, -32700, 'Parse error: expected valid JSON-RPC 2.0 body.');
  }

  if (!rpc || rpc.jsonrpc !== '2.0' || !rpc.method) {
    return rpcError(rpc?.id, -32600, 'Invalid Request: expected jsonrpc "2.0" and method.');
  }

  switch (rpc.method) {
    case 'initialize':
      return rpcResult(rpc.id, {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: { listChanged: true },
        },
        serverInfo: {
          name: 'payka-x402-coingecko',
          version: '1.2.0',
        },
      });

    case 'notifications/initialized':
      return new Response(null, { status: 202 });

    case 'ping':
      return rpcResult(rpc.id, { ok: true, timestamp: new Date().toISOString() });

    case 'tools/list':
      return rpcResult(rpc.id, { tools: allTools });

    case 'tools/call': {
      const toolName = String(rpc.params?.name || '');
      const args = (rpc.params?.arguments || {}) as Record<string, any>;

      let priceUsdc: number | undefined = BUILTIN_PRICES[toolName];
      let recipient = env.PAYKA_TREASURY_WALLET || DEFAULT_SELLER_WALLET;
      let matchedPlugin: PaykaPluginRecord | null = null;

      if (priceUsdc === undefined && toolName.startsWith('payka_plugin_')) {
        const slugCandidate = toolName.slice('payka_plugin_'.length).replace(/_/g, '-');
        matchedPlugin =
          customPlugins.find((p) => p.slug.replace(/-/g, '_') === toolName.slice('payka_plugin_'.length)) ||
          (await getCustomPluginBySlug(slugCandidate, env));

        if (matchedPlugin && !matchedPlugin.paused) {
          priceUsdc = matchedPlugin.priceUsdc;
          recipient = matchedPlugin.payoutWallet || recipient;
        }
      }

      if (priceUsdc === undefined) {
        return rpcError(rpc.id, -32602, `Unknown or paused MCP tool "${toolName}".`);
      }

      // Enforce agent Spend-Cap Guardrail header (`X-Wallet-Spend-Cap`)
      const capHeader = request.headers.get('X-Wallet-Spend-Cap');
      if (capHeader !== null) {
        const capNum = Number(capHeader);
        if (Number.isFinite(capNum) && priceUsdc > capNum + 1e-9) {
          return rpcError(
            rpc.id,
            -32001,
            `Spend-Cap Guardrail Blocked: "${toolName}" costs $${priceUsdc.toFixed(2)} USDC, exceeding X-Wallet-Spend-Cap ($${capNum.toFixed(2)}).`,
            { code: 'SPEND_CAP_EXCEEDED', price_usdc: priceUsdc, spend_cap_usdc: capNum }
          );
        }
      }

      const sig =
        extractPaymentSignature(request) ||
        (typeof args.payment_signature === 'string' ? args.payment_signature.trim() : null);

      const verification = await verifyPaymentSignature({
        signature: sig,
        amountUsdc: priceUsdc,
        recipient,
        resource: `mcp://${toolName}`,
        env,
      });

      if (!verification.ok) {
        const challengeBody = await verification.response.json();
        return rpcError(
          rpc.id,
          402,
          `HTTP 402 Payment Required ($${priceUsdc.toFixed(2)} USDC on Solana) to execute ${toolName}.`,
          challengeBody
        );
      }

      const mint = String(args.mint || '').trim();
      try {
        let report;
        if (matchedPlugin) {
          report = await runCustomPluginReport(matchedPlugin, mint, env);
        } else if (toolName === 'payka_rug_check') {
          report = await getRugCheckReport(mint, env);
        } else if (toolName === 'payka_why_moved') {
          report = await getWhyMovedReport(mint, env);
        } else if (toolName === 'payka_swap_guard') {
          const quotePrice = args.quote_price !== undefined ? Number(args.quote_price) : null;
          report = await getSwapGuardReport(mint, quotePrice, env);
        } else if (toolName === 'payka_new_pool_scout') {
          report = await getNewPoolScoutReport(mint, env);
        } else if (toolName === 'payka_dao_treasury') {
          report = await getDaoTreasuryAuditReport(mint, env);
        } else if (toolName === 'payka_whale_flow') {
          report = await getWhaleFlowReport(mint, env);
        } else {
          return rpcError(rpc.id, -32602, `Unhandled MCP tool "${toolName}".`);
        }

        const payload: Record<string, unknown> = {
          payment_receipt: verification.receipt,
          report,
        };

        if (matchedPlugin) {
          payload.seller_plugin = {
            slug: matchedPlugin.slug,
            title: matchedPlugin.title,
            category: matchedPlugin.category,
            seller_wallet: matchedPlugin.payoutWallet,
            coingecko_feeds: matchedPlugin.coingeckoFeeds,
          };
          payload.seller_analyst_prompt = matchedPlugin.prompt;
          payload.grounding_instruction =
            'Synthesize your answer using ONLY the verified CoinGecko metrics and source_endpoint citations in `report`, applying `seller_analyst_prompt` without inventing numbers.';
        }

        return rpcResult(rpc.id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
          isError: false,
        });
      } catch (err) {
        return rpcResult(rpc.id, {
          content: [
            {
              type: 'text',
              text: `Error executing ${toolName}: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        });
      }
    }

    default:
      return rpcError(rpc.id, -32601, `Method not found: ${rpc.method}`);
  }
}
