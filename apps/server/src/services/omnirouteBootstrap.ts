import type { AppConfig } from "../config/env.ts";

export interface BootstrapResult {
  ok: boolean;
  status: "already-valid" | "registered" | "skipped" | "failed";
  detail?: string;
}

function extractCookiePair(res: Response): string | null {
  const hdrs = res.headers as Headers & { getSetCookie?: () => string[] };
  const rawCookies =
    typeof hdrs.getSetCookie === "function"
      ? hdrs.getSetCookie()
      : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie")!]
        : [];

  const pairs: string[] = [];
  for (const raw of rawCookies) {
    const first = raw.split(";")[0]?.trim();
    if (first && first.includes("=")) {
      pairs.push(first);
    }
  }
  return pairs.length > 0 ? pairs.join("; ") : null;
}

/**
 * Registers `OMNIROUTE_API_KEY` inside OmniRoute idempotently via admin login + `/api/keys/import`
 * without triggering OmniRoute's 30s `_unknownKeyCache` negative cache prior to import.
 */
export async function ensureOmniRouteKeyRegistered(opts: {
  omnirouteUrl: string;
  omnirouteApiKey: string;
  initialPassword?: string;
  fetchImpl?: typeof fetch;
}): Promise<BootstrapResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const key = opts.omnirouteApiKey.trim();
  if (!key || !/^sk-[A-Za-z0-9_-]{29,}$/.test(key)) {
    return { ok: false, status: "skipped", detail: "no-valid-sk-key" };
  }

  try {
    const health = await fetchImpl(`${opts.omnirouteUrl}/api/monitoring/health`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!health.ok) {
      return { ok: false, status: "failed", detail: `health-${health.status}` };
    }
  } catch {
    return { ok: false, status: "failed", detail: "omniroute-unreachable" };
  }

  const password = opts.initialPassword?.trim() ?? "";
  if (!password) {
    // Without INITIAL_PASSWORD, fall back to probing whether the key already works
    try {
      const check = await fetchImpl(`${opts.omnirouteUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(2500),
      });
      return check.ok
        ? { ok: true, status: "already-valid" }
        : { ok: false, status: "skipped", detail: "missing-initial-password" };
    } catch {
      return { ok: false, status: "failed", detail: "omniroute-unreachable" };
    }
  }

  try {
    const loginRes = await fetchImpl(`${opts.omnirouteUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
      signal: AbortSignal.timeout(4000),
    });
    const cookie = extractCookiePair(loginRes);
    if (!loginRes.ok || !cookie) {
      return { ok: false, status: "failed", detail: `login-${loginRes.status}` };
    }

    const importRes = await fetchImpl(`${opts.omnirouteUrl}/api/keys/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ name: "vyrkyr-cockpit", key }),
      signal: AbortSignal.timeout(4000),
    });

    if (importRes.status === 201) {
      return { ok: true, status: "registered" };
    }
    if (importRes.status === 200 || importRes.status === 409) {
      return { ok: true, status: "already-valid" };
    }
    return { ok: false, status: "failed", detail: `import-${importRes.status}` };
  } catch {
    return { ok: false, status: "failed", detail: "bootstrap-network-error" };
  }
}

/** Retries OmniRoute client-key registration gently on startup until OmniRoute is ready. */
export function startOmniRouteBootstrapLoop(
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
): () => void {
  if (!config.omnirouteApiKey || !config.omnirouteInitialPassword) {
    return () => {};
  }

  let cancelled = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const delays = [500, 3000, 6000, 10000, 15000, 20000];

  const tick = async () => {
    if (cancelled || attempt >= delays.length) return;
    attempt += 1;
    const result = await ensureOmniRouteKeyRegistered({
      omnirouteUrl: config.omnirouteUrl,
      omnirouteApiKey: config.omnirouteApiKey,
      initialPassword: config.omnirouteInitialPassword,
      fetchImpl,
    });
    if (result.ok) {
      if (result.status === "registered") {
        console.log("[vyrkyr-engine] Bootstrapped OMNIROUTE_API_KEY in OmniRoute.");
      }
      return;
    }
    if (!cancelled && attempt < delays.length) {
      timer = setTimeout(() => void tick(), delays[attempt]!);
      timer.unref?.();
    }
  };

  timer = setTimeout(() => void tick(), delays[0]!);
  timer.unref?.();

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}
