import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export interface AppConfig {
  port: number;
  host: string;
  openclawUrl: string;
  openclawGatewayToken: string;
  omnirouteUrl: string;
  omnirouteApiKey: string;
  vyrkyrUiToken: string;
  cfAccessTeamDomain: string;
  cfAccessAud: string;
  trustCloudflareHeaders: boolean;
  workspaceDir: string;
  dataDir: string;
  configFile: string;
  webDistDir: string;
  vncHost: string;
  vncPort: number;
  browserCdpUrl: string;
  geminiApiKey: string;
  groqApiKey: string;
  cerebrasApiKey: string;
  nvidiaApiKey: string;
  cloudflareAccountId: string;
  cloudflareAiToken: string;
  ollamaUrl: string;
  omnirouteInitialPassword?: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  defaultModel: string;
}

const EnvSchema = z.object({
  VYRKYR_UI_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  VYRKYR_UI_HOST: z.string().trim().min(1).default("127.0.0.1"),
  OPENCLAW_URL: z.string().trim().url().default("http://127.0.0.1:18789"),
  OPENCLAW_GATEWAY_TOKEN: z.string().trim().default(""),
  OMNIROUTE_URL: z.string().trim().url().default("http://127.0.0.1:20128"),
  OMNIROUTE_API_KEY: z.string().trim().default(""),
  VYRKYR_UI_TOKEN: z.string().trim().default(""),
  CF_ACCESS_TEAM_DOMAIN: z.string().trim().default(""),
  CF_ACCESS_AUD: z.string().trim().default(""),
  TRUST_CLOUDFLARE_HEADERS: z.string().trim().default("false"),
  VYRKYR_WORKSPACE_DIR: z.string().trim().default(""),
  VYRKYR_DATA_DIR: z.string().trim().default(""),
  VYRKYR_CONFIG_FILE: z.string().trim().default(""),
  VYRKYR_WEB_DIST: z.string().trim().default(""),
  VNC_HOST: z.string().trim().default("127.0.0.1"),
  VNC_PORT: z.coerce.number().int().min(1).max(65535).default(5900),
  BROWSER_CDP_URL: z.string().trim().default("http://127.0.0.1:18800"),
  GEMINI_API_KEY: z.string().trim().default(""),
  GROQ_API_KEY: z.string().trim().default(""),
  CEREBRAS_API_KEY: z.string().trim().default(""),
  NVIDIA_API_KEY: z.string().trim().default(""),
  CF_ACCOUNT_ID: z.string().trim().default(""),
  CF_API_TOKEN: z.string().trim().default(""),
  OLLAMA_BASE_URL: z.string().trim().default(""),
  INITIAL_PASSWORD: z.string().trim().default(""),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10000).default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60_000),
  VYRKYR_DEFAULT_MODEL: z
    .string()
    .trim()
    .default("tokenrouter/deepseek/deepseek-v4.1-flash-1017-free"),
});

/** Loads root .env into process.env only for unset keys so explicit env overrides win. */
export function loadDotEnvIfPresent(rootDir: string): void {
  if (process.env.VYRKYR_DISABLE_DOTENV === "true") return;
  const envFile = path.join(rootDir, ".env");
  if (!fs.existsSync(envFile)) return;
  const raw = fs.readFileSync(envFile, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!(key in process.env) || process.env[key] === "") {
      process.env[key] = val;
    }
  }
}

export function findRepoRoot(startDir = process.cwd()): string {
  const candidates = [
    startDir,
    path.resolve(startDir, ".."),
    path.resolve(startDir, "../.."),
    "/app",
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, ".env")) ||
      fs.existsSync(path.join(dir, "config", "openclaw.json")) ||
      fs.existsSync(path.join(dir, "workspace", "IDENTITY.md"))
    ) {
      return dir;
    }
  }
  return startDir;
}

export function loadConfig(repoRoot = findRepoRoot()): AppConfig {
  loadDotEnvIfPresent(repoRoot);
  const parsed = EnvSchema.parse(process.env);
  const workspaceDir = path.resolve(
    parsed.VYRKYR_WORKSPACE_DIR || path.join(repoRoot, "workspace"),
  );
  const configFile = path.resolve(
    parsed.VYRKYR_CONFIG_FILE || path.join(repoRoot, "config", "openclaw.json"),
  );
  const webDistDir = path.resolve(
    parsed.VYRKYR_WEB_DIST || path.join(repoRoot, "apps", "web", "dist"),
  );
  const dataDir = path.resolve(parsed.VYRKYR_DATA_DIR || path.join(repoRoot, "data"));

  const uiToken = parsed.VYRKYR_UI_TOKEN || parsed.OPENCLAW_GATEWAY_TOKEN;

  return {
    port: parsed.VYRKYR_UI_PORT,
    host: parsed.VYRKYR_UI_HOST,
    openclawUrl: parsed.OPENCLAW_URL.replace(/\/+$/, ""),
    openclawGatewayToken: parsed.OPENCLAW_GATEWAY_TOKEN,
    omnirouteUrl: parsed.OMNIROUTE_URL.replace(/\/+$/, ""),
    omnirouteApiKey: parsed.OMNIROUTE_API_KEY,
    vyrkyrUiToken: uiToken,
    cfAccessTeamDomain: parsed.CF_ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, "").replace(/\/+$/, ""),
    cfAccessAud: parsed.CF_ACCESS_AUD,
    trustCloudflareHeaders: parsed.TRUST_CLOUDFLARE_HEADERS.toLowerCase() === "true",
    workspaceDir,
    dataDir,
    configFile,
    webDistDir,
    vncHost: parsed.VNC_HOST,
    vncPort: parsed.VNC_PORT,
    browserCdpUrl: parsed.BROWSER_CDP_URL.replace(/\/+$/, ""),
    geminiApiKey: parsed.GEMINI_API_KEY,
    groqApiKey: parsed.GROQ_API_KEY,
    cerebrasApiKey: parsed.CEREBRAS_API_KEY,
    nvidiaApiKey: parsed.NVIDIA_API_KEY,
    cloudflareAccountId: parsed.CF_ACCOUNT_ID,
    cloudflareAiToken: parsed.CF_API_TOKEN,
    ollamaUrl: parsed.OLLAMA_BASE_URL.replace(/\/+$/, ""),
    omnirouteInitialPassword: parsed.INITIAL_PASSWORD,
    rateLimitMax: parsed.RATE_LIMIT_MAX,
    rateLimitWindowMs: parsed.RATE_LIMIT_WINDOW_MS,
    defaultModel: parsed.VYRKYR_DEFAULT_MODEL,
  };
}
