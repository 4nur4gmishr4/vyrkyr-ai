import crypto from "node:crypto";

export interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export type JwksResolver = (teamDomain: string) => Promise<JwkKey[]>;

/** Creates a 5-minute TTL cached JWKS fetcher for Cloudflare Access certificates. */
export function createJwksResolver(opts?: {
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
}): JwksResolver {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const cacheTtlMs = opts?.cacheTtlMs ?? 5 * 60_000;
  const cache = new Map<string, { keys: JwkKey[]; expiresAt: number }>();

  return async (teamDomain: string): Promise<JwkKey[]> => {
    const cached = cache.get(teamDomain);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.keys;
    }

    const url = `https://${teamDomain}/cdn-cgi/access/certs`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) {
      throw new Error(`Failed fetching Cloudflare Access JWKS (${res.status})`);
    }
    const data = (await res.json()) as { keys?: JwkKey[] };
    const keys = Array.isArray(data.keys) ? data.keys : [];
    cache.set(teamDomain, { keys, expiresAt: Date.now() + cacheTtlMs });
    return keys;
  };
}

export const SESSION_COOKIE_NAME = "vyrkyr_session";

function deriveCookieHmacKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(`vyrkyr-cookie-key-v1:${secret.trim()}`).digest();
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

/** Issues an HMAC-SHA256 signed HttpOnly cookie token derived from the operator secret. */
export function createSignedSessionCookieValue(
  expectedSecret: string,
  opts?: { ttlSeconds?: number; nowSeconds?: number },
): string {
  const now = opts?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = now + (opts?.ttlSeconds ?? 30 * 24 * 60 * 60);
  const payload = Buffer.from(JSON.stringify({ v: 1, iat: now, exp })).toString("base64url");
  const sig = crypto
    .createHmac("sha256", deriveCookieHmacKey(expectedSecret))
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

/** Verifies an HttpOnly signed session cookie value in constant time without storing raw secret. */
export function verifySignedSessionCookieValue(
  cookieHeader: string | undefined,
  expectedSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!cookieHeader || !expectedSecret) return false;
  const raw = parseCookieValue(cookieHeader, SESSION_COOKIE_NAME);
  if (!raw) return false;
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const payloadB64 = raw.slice(0, dot);
  const sigB64 = raw.slice(dot + 1);
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac("sha256", deriveCookieHmacKey(expectedSecret))
    .update(payloadB64)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, "base64url");
  } catch {
    return false;
  }
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      v?: number;
      exp?: number;
    };
    return parsed.v === 1 && typeof parsed.exp === "number" && parsed.exp > nowSeconds;
  } catch {
    return false;
  }
}

/** Constant-time bearer comparison hashed to fixed 32-byte SHA-256 digests. */
export function verifyBearerToken(
  authHeader: string | undefined,
  expectedSecret: string,
): boolean {
  if (!authHeader || !expectedSecret) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;

  const actualDigest = crypto.createHash("sha256").update(match[1].trim()).digest();
  const expectedDigest = crypto.createHash("sha256").update(expectedSecret.trim()).digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

export interface CfAccessVerification {
  valid: boolean;
  email?: string;
  reason?: string;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface JwtPayload {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  email?: string;
  sub?: string;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const decoded = Buffer.from(segment, "base64url").toString("utf8");
    return JSON.parse(decoded) as T;
  } catch {
    return null;
  }
}

/** Verifies Cloudflare Access `Cf-Access-Jwt-Assertion` RS256 token via WebCrypto. */
export async function verifyCloudflareAccessJwt(
  token: string | undefined,
  opts: {
    teamDomain: string;
    audience: string;
    getJwks: JwksResolver;
  },
): Promise<CfAccessVerification> {
  if (!token || !opts.teamDomain || !opts.audience) {
    return { valid: false, reason: "missing-cf-config-or-token" };
  }

  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "malformed-jwt" };
  }

  const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
  const header = decodeBase64UrlJson<JwtHeader>(headerSeg);
  const payload = decodeBase64UrlJson<JwtPayload>(payloadSeg);
  if (!header || !payload || header.alg !== "RS256") {
    return { valid: false, reason: "unsupported-alg-or-claims" };
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) {
    return { valid: false, reason: "expired" };
  }
  if (typeof payload.nbf === "number" && payload.nbf > now + 30) {
    return { valid: false, reason: "not-yet-valid" };
  }

  const expectedIss = `https://${opts.teamDomain}`;
  if (payload.iss !== expectedIss) {
    return { valid: false, reason: "issuer-mismatch" };
  }

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(opts.audience)) {
    return { valid: false, reason: "audience-mismatch" };
  }

  const keys = await opts.getJwks(opts.teamDomain);
  const candidates = header.kid
    ? keys.filter((k) => k.kid === header.kid)
    : keys;

  const signedBytes = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
  const signatureBytes = Buffer.from(sigSeg, "base64url");

  for (const jwk of candidates) {
    try {
      const cryptoKey = await crypto.webcrypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const ok = await crypto.webcrypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        cryptoKey,
        signatureBytes,
        signedBytes,
      );
      if (ok) {
        return { valid: true, email: payload.email ?? payload.sub };
      }
    } catch {
      // Try next candidate JWK
    }
  }

  return { valid: false, reason: "signature-invalid" };
}
