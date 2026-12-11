import type { AppConfig } from "../config/env.ts";
import type { ModelOption } from "./telemetry.ts";

export interface DirectProviderInfo {
  id: "google" | "groq" | "cerebras" | "cloudflare" | "nvidia" | "ollama";
  label: string;
  configured: boolean;
  defaultModelId: string;
  models: ModelOption[];
}

export interface DirectUpstreamTarget {
  providerId: DirectProviderInfo["id"];
  url: string;
  apiKey: string;
  upstreamModel: string;
  displayModel: string;
}

export function listConfiguredDirectProviders(config: AppConfig): DirectProviderInfo[] {
  const providers: DirectProviderInfo[] = [
    {
      id: "google",
      label: "Google Gemini",
      configured: Boolean(config.geminiApiKey),
      defaultModelId: "direct/google/gemini-2.5-flash",
      models: [
        { id: "direct/google/gemini-2.5-flash", label: "Gemini 2.5 Flash (Direct)" },
        { id: "direct/google/gemini-2.5-pro", label: "Gemini 2.5 Pro (Direct)" },
      ],
    },
    {
      id: "cloudflare",
      label: "Cloudflare Workers AI",
      configured: Boolean(config.cloudflareAccountId && config.cloudflareAiToken),
      defaultModelId: "direct/cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      models: [
        {
          id: "direct/cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          label: "Llama 3.3 70B (Cloudflare)",
        },
        {
          id: "direct/cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1017",
          label: "DeepSeek V4.1 Flash (Cloudflare)",
        },
        {
          id: "direct/cloudflare/@cf/qwen/qwen3.8-27b",
          label: "Qwen 3.8 27B (Cloudflare)",
        },
      ],
    },
    {
      id: "cerebras",
      label: "Cerebras",
      configured: Boolean(config.cerebrasApiKey),
      defaultModelId: "direct/cerebras/llama-3.3-70b",
      models: [
        { id: "direct/cerebras/llama-3.3-70b", label: "Llama 3.3 70B (Cerebras)" },
        { id: "direct/cerebras/qwen-3-32b", label: "Qwen 3 32B (Cerebras)" },
      ],
    },
    {
      id: "groq",
      label: "Groq",
      configured: Boolean(config.groqApiKey),
      defaultModelId: "direct/groq/llama-3.3-70b-versatile",
      models: [
        { id: "direct/groq/llama-3.3-70b-versatile", label: "Llama 3.3 70B (Groq)" },
        { id: "direct/groq/qwen/qwen3-32b", label: "Qwen 3 32B (Groq)" },
      ],
    },
    {
      id: "nvidia",
      label: "NVIDIA NIM",
      configured: Boolean(config.nvidiaApiKey),
      defaultModelId: "direct/nvidia/meta/llama-3.3-70b-instruct",
      models: [
        { id: "direct/nvidia/meta/llama-3.3-70b-instruct", label: "Llama 3.3 70B (NVIDIA)" },
      ],
    },
    {
      id: "ollama",
      label: "Ollama Local",
      configured: Boolean(config.ollamaUrl),
      defaultModelId: "direct/ollama/qwen3:8b",
      models: [
        { id: "direct/ollama/qwen3:8b", label: "Qwen 3 8B (Ollama)" },
        { id: "direct/ollama/qwen3:4b", label: "Qwen 3 4B (Ollama)" },
      ],
    },
  ];
  return providers;
}

function resolveProviderTarget(
  providerId: DirectProviderInfo["id"],
  upstreamModel: string,
  config: AppConfig,
): DirectUpstreamTarget | null {
  switch (providerId) {
    case "google":
      if (!config.geminiApiKey) return null;
      return {
        providerId,
        url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        apiKey: config.geminiApiKey,
        upstreamModel,
        displayModel: `direct/google/${upstreamModel}`,
      };
    case "cloudflare":
      if (!config.cloudflareAccountId || !config.cloudflareAiToken) return null;
      return {
        providerId,
        url: `https://api.cloudflare.com/client/v4/accounts/${config.cloudflareAccountId}/ai/v1/chat/completions`,
        apiKey: config.cloudflareAiToken,
        upstreamModel,
        displayModel: `direct/cloudflare/${upstreamModel}`,
      };
    case "cerebras":
      if (!config.cerebrasApiKey) return null;
      return {
        providerId,
        url: "https://api.cerebras.ai/v1/chat/completions",
        apiKey: config.cerebrasApiKey,
        upstreamModel,
        displayModel: `direct/cerebras/${upstreamModel}`,
      };
    case "groq":
      if (!config.groqApiKey) return null;
      return {
        providerId,
        url: "https://api.groq.com/openai/v1/chat/completions",
        apiKey: config.groqApiKey,
        upstreamModel,
        displayModel: `direct/groq/${upstreamModel}`,
      };
    case "nvidia":
      if (!config.nvidiaApiKey) return null;
      return {
        providerId,
        url: "https://integrate.api.nvidia.com/v1/chat/completions",
        apiKey: config.nvidiaApiKey,
        upstreamModel,
        displayModel: `direct/nvidia/${upstreamModel}`,
      };
    case "ollama":
      if (!config.ollamaUrl) return null;
      return {
        providerId,
        url: `${config.ollamaUrl}/v1/chat/completions`,
        apiKey: "",
        upstreamModel,
        displayModel: `direct/ollama/${upstreamModel}`,
      };
  }
}

export function resolveDirectUpstream(
  requestedModel: string | undefined,
  config: AppConfig,
): DirectUpstreamTarget | null {
  const model = requestedModel?.trim() ?? "";
  if (model.startsWith("direct/")) {
    const rest = model.slice("direct/".length);
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const providerId = rest.slice(0, slash) as DirectProviderInfo["id"];
      const upstreamModel = rest.slice(slash + 1);
      if (
        upstreamModel &&
        ["google", "groq", "cerebras", "cloudflare", "nvidia", "ollama"].includes(providerId)
      ) {
        return resolveProviderTarget(providerId, upstreamModel, config);
      }
    }
    return null;
  }

  for (const info of listConfiguredDirectProviders(config)) {
    if (!info.configured) continue;
    const prefix = `direct/${info.id}/`;
    const upstreamModel = info.defaultModelId.slice(prefix.length);
    const target = resolveProviderTarget(info.id, upstreamModel, config);
    if (target) return target;
  }
  return null;
}

export async function probeOllamaModels(
  ollamaUrl: string,
  fetchImpl: typeof fetch,
): Promise<ModelOption[]> {
  if (!ollamaUrl) return [];
  try {
    const res = await fetchImpl(`${ollamaUrl}/api/tags`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    return (data.models ?? [])
      .map((m) => m.name?.trim() ?? "")
      .filter(Boolean)
      .slice(0, 12)
      .map((name) => ({
        id: `direct/ollama/${name}`,
        label: `${name} (Ollama)`,
      }));
  } catch {
    return [];
  }
}
