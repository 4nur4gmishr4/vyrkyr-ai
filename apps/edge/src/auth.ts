import { timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "vyrkyr_session";

export interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export interface AuthResult {
  authenticated: boolean;
  mode: "cf-access" | "bearer" | "cookie" | "open";
  email?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(segment: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (segment.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function sha256Bytes(value: string): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

async function importCookieHmacKey(secret: string): Promise<CryptoKey> {
  const keyBytes = await crypto.subtle.digest("SHA-256", encoder.encode(`vyrkyr-cookie-key-v1:${secret.trim()}`));
  return crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Extracts a named URL-decoded value from a Cookie request header. */
export function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Issues an HMAC-SHA256 signed HttpOnly cookie token derived from VYRKYR_UI_TOKEN. */
export async function createSignedSessionCookieValue(
  expectedSecret: string,
  opts?: { ttlSeconds?: number; nowSeconds?: number },
): Promise<string> {
  const now = opts?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = now + (opts?.ttlSeconds ?? 30 * 24 * 60 * 60);
  const payload = toBase64Url(encoder.encode(JSON.stringify({ v: 1, iat: now, exp })));
  const key = await importCookieHmacKey(expectedSecret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

/** Verifies the HMAC-SHA256 signed session cookie in constant time via Web Crypto. */
export async function verifySignedSessionCookieValue(
  cookieHeader: string | undefined,
  expectedSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!cookieHeader || !expectedSecret) return false;
  const raw = parseCookieValue(cookieHeader, SESSION_COOKIE_NAME);
  if (!raw) return false;
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const payloadB64 = raw.slice(0, dot);
  const sigB64 = raw.slice(dot + 1);
  if (!payloadB64 || !sigB64) return false;

  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return false;

  const key = await importCookieHmacKey(expectedSecret);
  const validSig = await crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(payloadB64));
  if (!validSig) return false;

  const payloadBytes = fromBase64Url(payloadB64);
  if (!payloadBytes) return false;
  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as { v?: number; exp?: number };
    return parsed.v === 1 && typeof parsed.exp === "number" && parsed.exp > nowSeconds;
  } catch {
    return false;
  }
}

/** Compares a Bearer token against VYRKYR_UI_TOKEN using fixed-length SHA-256 digests. */
export async function verifyBearerToken(
  authHeader: string | undefined,
  expectedSecret: string,
): Promise<boolean> {
  if (!authHeader || !expectedSecret) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;

  const [actualDigest, expectedDigest] = await Promise.all([
    sha256Bytes(match[1].trim()),
    sha256Bytes(expectedSecret.trim()),
  ]);
  return timingSafeEqual(actualDigest, expectedDigest);
}

/** Verifies Cloudflare Access Cf-Access-Jwt-Assertion RS256 token via Web Crypto. */
export async function verifyCloudflareAccessJwt(
  token: string | undefined,
  opts: {
    teamDomain: string;
    audience: string;
    fetchImpl?: typeof fetch;
  },
): Promise<{ valid: boolean; email?: string }> {
  if (!token || !opts.teamDomain || !opts.audience) {
    return { valid: false };
  }

  const parts = token.trim().split(".");
  if (parts.length !== 3) return { valid: false };

  const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
  const headerBytes = fromBase64Url(headerSeg);
  const payloadBytes = fromBase64Url(payloadSeg);
  const sigBytes = fromBase64Url(sigSeg);
  if (!headerBytes || !payloadBytes || !sigBytes) return { valid: false };

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    email?: string;
    sub?: string;
  };
  try {
    header = JSON.parse(decoder.decode(headerBytes));
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { valid: false };
  }

  if (header.alg !== "RS256") return { valid: false };
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return { valid: false };
  if (typeof payload.nbf === "number" && payload.nbf > now + 30) return { valid: false };
  if (payload.iss !== `https://${opts.teamDomain}`) return { valid: false };

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(opts.audience)) return { valid: false };

  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(`https://${opts.teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) return { valid: false };

  const data = (await res.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  const candidates = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  const signedBytes = encoder.encode(`${headerSeg}.${payloadSeg}`);

  for (const jwk of candidates) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sigBytes, signedBytes);
      if (ok) {
        return { valid: true, email: payload.email ?? payload.sub };
      }
    } catch {
      // Try next candidate JWK
    }
  }

  return { valid: false };
}

/** Authenticates an incoming Edge request against CF Access, Bearer token, or signed cookie. */
export async function authenticateRequest(
  headers: Headers,
  env: {
    VYRKYR_UI_TOKEN?: string;
    CF_ACCESS_TEAM_DOMAIN?: string;
    CF_ACCESS_AUD?: string;
    ALLOW_UNAUTHENTICATED?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<AuthResult> {
  if (env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD) {
    const cfJwt = headers.get("cf-access-jwt-assertion") ?? undefined;
    if (cfJwt) {
      const verified = await verifyCloudflareAccessJwt(cfJwt, {
        teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
        audience: env.CF_ACCESS_AUD,
        fetchImpl,
      });
      if (verified.valid) {
        return { authenticated: true, mode: "cf-access", email: verified.email };
      }
    }
  }

  const secret = env.VYRKYR_UI_TOKEN?.trim() ?? "";
  if (!secret) {
    if (env.ALLOW_UNAUTHENTICATED === "true") {
      return { authenticated: true, mode: "open" };
    }
    return { authenticated: false, mode: "bearer" };
  }

  if (await verifyBearerToken(headers.get("authorization") ?? undefined, secret)) {
    return { authenticated: true, mode: "bearer" };
  }

  if (await verifySignedSessionCookieValue(headers.get("cookie") ?? undefined, secret)) {
    return { authenticated: true, mode: "cookie" };
  }

  return { authenticated: false, mode: "bearer" };
}
