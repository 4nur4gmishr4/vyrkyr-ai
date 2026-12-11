#!/usr/bin/env bash
set -euo pipefail

# Starts virtual X display for Chromium and renders a token-slim runtime OpenClaw config
# enabling only active AI providers and configured messaging channels.
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
sleep 1

node - <<'EOF'
const fs = require("fs");

const env = process.env;
const providers = {};
const modelChain = [];

if (env.OMNIROUTE_API_KEY && env.OMNIROUTE_BASE_URL) {
  providers.omniroute = {
    baseUrl: env.OMNIROUTE_BASE_URL,
    apiKey: env.OMNIROUTE_API_KEY,
    api: "openai-completions",
    models: [
      {
        id: "tokenrouter/deepseek/deepseek-v4.1-flash-1017-free",
        name: "DeepSeek V4.1 Flash",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
      {
        id: "free-stack",
        name: "OmniRoute Free Stack",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 256000,
        maxTokens: 8192,
      },
      {
        id: "vision-agent",
        name: "Vision Agent",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push(
    "omniroute/tokenrouter/deepseek/deepseek-v4.1-flash-1017-free",
    "omniroute/free-stack",
  );
}

if (env.GEMINI_API_KEY) {
  providers.gemini = {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: env.GEMINI_API_KEY,
    api: "openai-completions",
    models: [
      {
        id: "gemini-2.5-flash",
        name: "Gemini 2.5 Flash",
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1000000,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push("gemini/gemini-2.5-flash");
}

if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN) {
  providers.cloudflare = {
    baseUrl: `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/ai/v1`,
    apiKey: env.CF_API_TOKEN,
    api: "openai-completions",
    models: [
      {
        id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        name: "Llama 3.3 70B (Cloudflare)",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
      {
        id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
        name: "DeepSeek V4.1 Flash (Cloudflare)",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
      {
        id: "@cf/qwen/qwen3.8-27b",
        name: "Qwen 3.8 27B (Cloudflare)",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push(
    "cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1017",
  );
}

if (env.CEREBRAS_API_KEY) {
  providers.cerebras = {
    baseUrl: "https://api.cerebras.ai/v1",
    apiKey: env.CEREBRAS_API_KEY,
    api: "openai-completions",
    models: [
      {
        id: "llama-3.3-70b",
        name: "Llama 3.3 70B (Cerebras)",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 65536,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push("cerebras/llama-3.3-70b");
}

if (env.GROQ_API_KEY) {
  providers.groq = {
    baseUrl: "https://api.groq.com/openai/v1",
    apiKey: env.GROQ_API_KEY,
    api: "openai-completions",
    models: [
      {
        id: "llama-3.3-70b-versatile",
        name: "Llama 3.3 70B (Groq)",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push("groq/llama-3.3-70b-versatile");
}

if (env.NVIDIA_API_KEY) {
  providers.nvidia = {
    baseUrl: "https://integrate.api.nvidia.com/v1",
    apiKey: env.NVIDIA_API_KEY,
    api: "openai-completions",
    models: [
      {
        id: "meta/llama-3.3-70b-instruct",
        name: "Llama 3.3 70B (NVIDIA)",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  };
  modelChain.push("nvidia/meta/llama-3.3-70b-instruct");
}

if (env.OLLAMA_BASE_URL) {
  providers.ollama = {
    baseUrl: `${env.OLLAMA_BASE_URL.replace(/\/+$/, "")}/v1`,
    apiKey: "ollama",
    api: "openai-completions",
    models: [
      {
        id: "qwen3:8b",
        name: "Qwen 3 8B (Ollama)",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32768,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push("ollama/qwen3:8b");
}

if (modelChain.length === 0) {
  providers.gemini = {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: "unconfigured",
    api: "openai-completions",
    models: [
      {
        id: "gemini-2.5-flash",
        name: "Gemini 2.5 Flash (Needs Key)",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1000000,
        maxTokens: 8192,
      },
    ],
  };
  modelChain.push("gemini/gemini-2.5-flash");
}

const pluginAllow = ["browser", "memory-core"];
const pluginEntries = {
  browser: { enabled: true },
};
let channels;

if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_TOKEN.trim()) {
  pluginAllow.push("telegram");
  pluginEntries.telegram = { enabled: true };
  channels = {
    telegram: {
      name: "Vyrkyr AI",
      enabled: true,
      botToken: env.TELEGRAM_BOT_TOKEN.trim(),
      dmPolicy: "pairing",
      groups: {
        "*": { requireMention: true },
      },
    },
  };
}

const runtimeConfig = {
  gateway: {
    port: Number(env.OPENCLAW_GATEWAY_PORT || 18789),
    mode: "local",
    auth: {
      mode: "token",
      token: env.OPENCLAW_GATEWAY_TOKEN || "vyrkyr-local-gateway",
    },
    http: {
      endpoints: {
        chatCompletions: { enabled: true },
      },
    },
  },
  models: {
    mode: "merge",
    providers,
  },
  agents: {
    defaults: {
      workspace: "~/.openclaw/workspace",
      model: {
        primary: modelChain[0],
        ...(modelChain.length > 1 ? { fallbacks: modelChain.slice(1) } : {}),
      },
    },
  },
  tools: {
    allow: [
      "exec",
      "process",
      "read",
      "write",
      "edit",
      "browser",
      "web_search",
      "web_fetch",
      "memory_search",
      "memory_get",
    ],
  },
  browser: {
    enabled: true,
    headless: false,
    noSandbox: true,
    extensionRelay: { allowLegacyAuth: false },
  },
  plugins: {
    allow: pluginAllow,
    entries: pluginEntries,
  },
  ...(channels ? { channels } : {}),
};

fs.writeFileSync("/tmp/openclaw.runtime.json", JSON.stringify(runtimeConfig, null, 2));
EOF

export OPENCLAW_CONFIG_PATH=/tmp/openclaw.runtime.json
openclaw config validate
openclaw plugins registry --refresh >/dev/null 2>&1 || true

# Optional internal-only CDP TCP bridge when running in multi-container Docker bridge network
if [[ -n "${EXPOSE_INTERNAL_CDP:-}" ]]; then
  node -e '
    const net = require("net");
    const listenPort = Number(process.env.EXPOSE_INTERNAL_CDP || 18801);
    const srv = net.createServer((sock) => {
      const target = net.createConnection(18800, "127.0.0.1");
      sock.pipe(target);
      target.pipe(sock);
      sock.on("error", () => target.destroy());
      target.on("error", () => sock.destroy());
    });
    srv.listen(listenPort, "0.0.0.0");
  ' &
fi

exec openclaw gateway
