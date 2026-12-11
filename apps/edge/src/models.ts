import type { RuntimeEnv } from "./env.ts";
import { redactSecrets } from "./redact.ts";

export interface ModelOption {
  id: string;
  label: string;
}

export interface DirectProviderInfo {
  id: "google" | "groq" | "cerebras" | "cloudflare" | "nvidia" | "ollama";
  label: string;
  configured: boolean;
  defaultModelId: string;
  models: ModelOption[];
}

export interface ResolvedEdgeModel {
  displayId: string;
  route: "cloudflare" | "direct" | "openclaw" | "origin";
  provider: "cloudflare" | "google" | "groq" | "cerebras" | "origin";
  upstreamModel: string;
  endpointUrl?: string;
  apiKey?: string;
}

export const CLOUDFLARE_MODELS: ModelOption[] = [
  { id: "auto/best-coding", label: "Best Coding (Qwen 2.5 Coder 32B)" },
  { id: "auto/best-reasoning", label: "Deep Reasoning (Qwen 3.8 27B)" },
  { id: "auto/best-fast", label: "Fast (Llama 3.3 70B)" },
  {
    id: "direct/cloudflare/@cf/qwen/qwen2.5-coder-32b-instruct",
    label: "Qwen 2.5 Coder 32B (Cloudflare)",
  },
  {
    id: "direct/cloudflare/@cf/qwen/qwen3.8-27b",
    label: "Qwen 3.8 27B (Cloudflare)",
  },
  {
    id: "direct/cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    label: "Llama 3.3 70B (Cloudflare)",
  },
  {
    id: "direct/cloudflare/@cf/openai/gpt-oss-120b",
    label: "GPT-OSS 120B (Cloudflare)",
  },
  {
    id: "direct/cloudflare/@cf/meta/llama-4-scout-17b-16e-instruct",
    label: "Llama 4 Scout 17B (Cloudflare)",
  },
];

const ALIAS_TO_CF_MODEL: Record<string, string> = {
  "auto/best-coding": "@cf/qwen/qwen2.5-coder-32b-instruct",
  "auto/coding": "@cf/qwen/qwen2.5-coder-32b-instruct",
  "auto/best-reasoning": "@cf/qwen/qwen3.8-27b",
  "auto/best-fast": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "auto/fast": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "auto/best-chat": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "free-stack": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "free-summary": "@cf/meta/llama-4-scout-17b-16e-instruct",
};

export interface EffectiveProviderKeys {
  geminiApiKey?: string;
  groqApiKey?: string;
  cerebrasApiKey?: string;
}

export function listConfiguredEdgeProviders(
  env: RuntimeEnv,
  userKeys?: EffectiveProviderKeys,
): DirectProviderInfo[] {
  const geminiKey = userKeys?.geminiApiKey?.trim() || env.GEMINI_API_KEY?.trim();
  const groqKey = userKeys?.groqApiKey?.trim() || env.GROQ_API_KEY?.trim();
  const cerebrasKey = userKeys?.cerebrasApiKey?.trim() || env.CEREBRAS_API_KEY?.trim();

  return [
    {
      id: "cloudflare",
      label: "Cloudflare Workers AI",
      configured: Boolean(env.AI),
      defaultModelId: "auto/best-coding",
      models: CLOUDFLARE_MODELS.filter((m) => m.id.startsWith("direct/cloudflare/")),
    },
    {
      id: "google",
      label: "Google Gemini",
      configured: Boolean(geminiKey),
      defaultModelId: "direct/google/gemini-2.5-flash",
      models: [
        { id: "direct/google/gemini-2.5-flash", label: "Gemini 2.5 Flash (Direct)" },
        { id: "direct/google/gemini-2.5-pro", label: "Gemini 2.5 Pro (Direct)" },
      ],
    },
    {
      id: "groq",
      label: "Groq",
      configured: Boolean(groqKey),
      defaultModelId: "direct/groq/llama-3.3-70b-versatile",
      models: [
        { id: "direct/groq/llama-3.3-70b-versatile", label: "Llama 3.3 70B (Groq)" },
        { id: "direct/groq/qwen/qwen3-32b", label: "Qwen 3 32B (Groq)" },
      ],
    },
    {
      id: "cerebras",
      label: "Cerebras",
      configured: Boolean(cerebrasKey),
      defaultModelId: "direct/cerebras/llama-3.3-70b",
      models: [
        { id: "direct/cerebras/llama-3.3-70b", label: "Llama 3.3 70B (Cerebras)" },
        { id: "direct/cerebras/qwen-3-32b", label: "Qwen 3 32B (Cerebras)" },
      ],
    },
  ];
}

export function buildModelCatalog(
  env: RuntimeEnv,
  userKeys?: EffectiveProviderKeys,
): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];

  for (const p of listConfiguredEdgeProviders(env, userKeys)) {
    if (!p.configured || p.id === "cloudflare") continue;
    for (const opt of p.models) {
      if (!seen.has(opt.id)) {
        seen.add(opt.id);
        out.push(opt);
      }
    }
  }

  for (const opt of CLOUDFLARE_MODELS) {
    if (!seen.has(opt.id)) {
      seen.add(opt.id);
      out.push(opt);
    }
  }

  return out;
}

export function resolveEdgeModel(
  requestedModel: string | undefined,
  mode: "auto" | "openclaw" | "omniroute" | "direct",
  env: RuntimeEnv,
  userKeys?: EffectiveProviderKeys,
): ResolvedEdgeModel {
  const clean = requestedModel?.trim() || "auto/best-coding";
  const geminiKey = userKeys?.geminiApiKey?.trim() || env.GEMINI_API_KEY?.trim();
  const groqKey = userKeys?.groqApiKey?.trim() || env.GROQ_API_KEY?.trim();
  const cerebrasKey = userKeys?.cerebrasApiKey?.trim() || env.CEREBRAS_API_KEY?.trim();

  if ((mode === "openclaw" || clean === "vision-agent") && env.ORIGIN_URL?.trim()) {
    return {
      displayId: clean,
      route: "origin",
      provider: "origin",
      upstreamModel: clean,
    };
  }

  if (clean.startsWith("direct/google/") && geminiKey) {
    return {
      displayId: clean,
      route: "direct",
      provider: "google",
      upstreamModel: clean.slice("direct/google/".length),
      endpointUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: geminiKey,
    };
  }

  if (clean.startsWith("direct/groq/") && groqKey) {
    return {
      displayId: clean,
      route: "direct",
      provider: "groq",
      upstreamModel: clean.slice("direct/groq/".length),
      endpointUrl: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groqKey,
    };
  }

  if (clean.startsWith("direct/cerebras/") && cerebrasKey) {
    return {
      displayId: clean,
      route: "direct",
      provider: "cerebras",
      upstreamModel: clean.slice("direct/cerebras/".length),
      endpointUrl: "https://api.cerebras.ai/v1/chat/completions",
      apiKey: cerebrasKey,
    };
  }

  if (clean.startsWith("direct/cloudflare/")) {
    return {
      displayId: clean,
      route: "cloudflare",
      provider: "cloudflare",
      upstreamModel: clean.slice("direct/cloudflare/".length),
    };
  }

  if (ALIAS_TO_CF_MODEL[clean]) {
    return {
      displayId: clean,
      route: "cloudflare",
      provider: "cloudflare",
      upstreamModel: ALIAS_TO_CF_MODEL[clean]!,
    };
  }

  if (clean.startsWith("@cf/")) {
    return {
      displayId: `direct/cloudflare/${clean}`,
      route: "cloudflare",
      provider: "cloudflare",
      upstreamModel: clean,
    };
  }

  // Fallback for stale desktop/tokenrouter presets onto verified Free-plan Workers AI
  if (clean.includes("deepseek") || clean.includes("reason")) {
    return {
      displayId: "auto/best-reasoning",
      route: "cloudflare",
      provider: "cloudflare",
      upstreamModel: "@cf/qwen/qwen3.8-27b",
    };
  }

  return {
    displayId: "auto/best-coding",
    route: "cloudflare",
    provider: "cloudflare",
    upstreamModel: "@cf/qwen/qwen2.5-coder-32b-instruct",
  };
}

export interface ParsedSseDelta {
  delta: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
}

/** Parses both Workers AI native `{ response }` chunks and OpenAI-style `{ choices }` deltas. */
export function parseSsePayload(payload: string): ParsedSseDelta | null {
  let parsed: {
    response?: unknown;
    choices?: Array<{
      delta?: {
        content?: unknown;
        reasoning_content?: unknown;
        tool_calls?: Array<{
          index?: number;
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };

  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  const choice = parsed.choices?.[0];
  let delta = "";
  if (typeof choice?.delta?.content === "string") {
    delta = choice.delta.content;
  } else if (typeof parsed.response === "string") {
    delta = parsed.response;
  }

  const toolCalls = choice?.delta?.tool_calls?.map((tc) => ({
    id: tc.id ?? `tool_${tc.index ?? 0}`,
    name: tc.function?.name ?? "tool",
    arguments: tc.function?.arguments ?? "",
  }));

  const usage = parsed.usage
    ? {
        promptTokens: parsed.usage.prompt_tokens ?? 0,
        completionTokens: parsed.usage.completion_tokens ?? 0,
        totalTokens:
          parsed.usage.total_tokens ??
          (parsed.usage.prompt_tokens ?? 0) + (parsed.usage.completion_tokens ?? 0),
      }
    : undefined;

  if (!delta && !usage && (!toolCalls || toolCalls.length === 0)) {
    return null;
  }

  return { delta, usage, toolCalls };
}

export function sanitizeOriginUrl(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function formatError(err: unknown): string {
  return redactSecrets(err instanceof Error ? err.message : String(err));
}
