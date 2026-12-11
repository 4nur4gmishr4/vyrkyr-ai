import { timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "vyrkyr_session";
export const OAUTH_STATE_COOKIE_NAME = "vyrkyr_oauth_state";

export interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export interface AuthResult {
  authenticated: boolean;
  mode: "cf-access" | "bearer" | "cookie" | "open";
  userId: string;
  role: "user" | "operator";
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
    const padded =
      segment.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (segment.length % 4)) % 4);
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
  const keyBytes = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`vyrkyr-cookie-key-v1:${secret.trim()}`),
  );
  return crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function importByokAesKey(secret: string): Promise<CryptoKey> {
  const keyBytes = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`vyrkyr-byok-key-v1:${secret.trim()}`),
  );
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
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

/** Returns the server HMAC signing key for session cookies and encrypted user keys. */
export function resolveSigningSecret(env: {
  AUTH_SIGNING_SECRET?: string;
  VYRKYR_UI_TOKEN?: string;
}): string {
  return (env.AUTH_SIGNING_SECRET || env.VYRKYR_UI_TOKEN || "").trim();
}

/** Derives a salted PBKDF2-SHA256 hash (100k iterations) compatible with Cloudflare Workers WebCrypto. */
export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 },
    keyMaterial,
    256,
  );
  return `pbkdf2_sha256$100000$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(bits))}`;
}

/** Verifies a plaintext password against a stored PBKDF2-SHA256 hash in constant time. */
export async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (!storedHash || !password) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number.parseInt(parts[1]!, 10);
  const salt = fromBase64Url(parts[2]!);
  const expected = fromBase64Url(parts[3]!);
  if (!salt || !expected || !Number.isFinite(iterations) || iterations < 10_000 || iterations > 100_000) {
    return false;
  }

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    keyMaterial,
    expected.length * 8,
  );
  const actual = new Uint8Array(bits);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Encrypts a JSON-serializable user API key bundle using AES-256-GCM. */
export async function encryptApiKeys(
  payload: Record<string, string | undefined>,
  secret: string,
): Promise<string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === "string" && v.trim()) clean[k] = v.trim();
  }
  if (Object.keys(clean).length === 0) return "";

  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const key = await importByokAesKey(secret);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(clean)),
  );
  return `enc:v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(ct))}`;
}

/** Decrypts a stored AES-256-GCM user API key bundle back to provider keys. */
export async function decryptApiKeys(
  encoded: string | null | undefined,
  secret: string,
): Promise<{ geminiApiKey?: string; groqApiKey?: string; cerebrasApiKey?: string }> {
  if (!encoded || !secret || !encoded.startsWith("enc:v1:")) return {};
  const parts = encoded.split(":");
  if (parts.length !== 4) return {};
  const iv = fromBase64Url(parts[2]!);
  const ct = fromBase64Url(parts[3]!);
  if (!iv || !ct) return {};
  try {
    const key = await importByokAesKey(secret);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    const parsed = JSON.parse(decoder.decode(pt)) as Record<string, unknown>;
    return {
      geminiApiKey: typeof parsed.geminiApiKey === "string" ? parsed.geminiApiKey : undefined,
      groqApiKey: typeof parsed.groqApiKey === "string" ? parsed.groqApiKey : undefined,
      cerebrasApiKey: typeof parsed.cerebrasApiKey === "string" ? parsed.cerebrasApiKey : undefined,
    };
  } catch {
    return {};
  }
}

/** Issues an HMAC-SHA256 signed HttpOnly cookie token scoped to a user ID or operator. */
export async function createSignedSessionCookieValue(
  signingSecret: string,
  opts?: {
    userId?: string;
    role?: "user" | "operator";
    ttlSeconds?: number;
    nowSeconds?: number;
  },
): Promise<string> {
  const now = opts?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = now + (opts?.ttlSeconds ?? 30 * 24 * 60 * 60);
  const uid = opts?.userId ?? "operator";
  const role = opts?.role ?? "operator";
  const payload = toBase64Url(encoder.encode(JSON.stringify({ v: 2, uid, role, iat: now, exp })));
  const key = await importCookieHmacKey(signingSecret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

/** Verifies an HttpOnly signed session cookie and extracts its scoped user identity. */
export async function verifySignedSessionCookie(
  cookieHeader: string | undefined,
  signingSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ valid: boolean; userId: string; role: "user" | "operator" }> {
  if (!cookieHeader || !signingSecret) {
    return { valid: false, userId: "", role: "user" };
  }
  const raw = parseCookieValue(cookieHeader, SESSION_COOKIE_NAME);
  if (!raw) return { valid: false, userId: "", role: "user" };
  const dot = raw.indexOf(".");
  if (dot <= 0) return { valid: false, userId: "", role: "user" };
  const payloadB64 = raw.slice(0, dot);
  const sigB64 = raw.slice(dot + 1);
  if (!payloadB64 || !sigB64) return { valid: false, userId: "", role: "user" };

  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return { valid: false, userId: "", role: "user" };

  const key = await importCookieHmacKey(signingSecret);
  const validSig = await crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(payloadB64));
  if (!validSig) return { valid: false, userId: "", role: "user" };

  const payloadBytes = fromBase64Url(payloadB64);
  if (!payloadBytes) return { valid: false, userId: "", role: "user" };
  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as {
      v?: number;
      uid?: string;
      role?: string;
      exp?: number;
    };
    if (typeof parsed.exp !== "number" || parsed.exp <= nowSeconds) {
      return { valid: false, userId: "", role: "user" };
    }
    if (parsed.v === 1) {
      return { valid: true, userId: "operator", role: "operator" };
    }
    if (parsed.v === 2 && typeof parsed.uid === "string" && parsed.uid.length > 0) {
      return {
        valid: true,
        userId: parsed.uid,
        role: parsed.role === "operator" ? "operator" : "user",
      };
    }
    return { valid: false, userId: "", role: "user" };
  } catch {
    return { valid: false, userId: "", role: "user" };
  }
}

/** Issues a signed short-lived CSRF state token for OAuth redirects. */
export async function createSignedOAuthState(signingSecret: string): Promise<string> {
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16))));
  const exp = Math.floor(Date.now() / 1000) + 600;
  const payload = toBase64Url(encoder.encode(JSON.stringify({ nonce, exp })));
  const key = await importCookieHmacKey(signingSecret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

/** Verifies the OAuth state query parameter matches the signed HttpOnly state cookie. */
export async function verifySignedOAuthState(
  stateParam: string | undefined,
  cookieHeader: string | undefined,
  signingSecret: string,
): Promise<boolean> {
  if (!stateParam || !cookieHeader || !signingSecret) return false;
  const cookieState = parseCookieValue(cookieHeader, OAUTH_STATE_COOKIE_NAME);
  if (!cookieState) return false;

  const [aBytes, bBytes] = await Promise.all([sha256Bytes(stateParam), sha256Bytes(cookieState)]);
  if (!timingSafeEqual(aBytes, bBytes)) return false;

  const dot = stateParam.indexOf(".");
  if (dot <= 0) return false;
  const payloadB64 = stateParam.slice(0, dot);
  const sigB64 = stateParam.slice(dot + 1);
  const sigBytes = fromBase64Url(sigB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !payloadBytes) return false;

  const key = await importCookieHmacKey(signingSecret);
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(payloadB64));
  if (!ok) return false;
  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as { exp?: number };
    return typeof parsed.exp === "number" && parsed.exp > Math.floor(Date.now() / 1000);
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

/** Authenticates an incoming Edge request against CF Access, Bearer token, or per-user cookie. */
export async function authenticateRequest(
  headers: Headers,
  env: {
    VYRKYR_UI_TOKEN?: string;
    AUTH_SIGNING_SECRET?: string;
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
        return {
          authenticated: true,
          mode: "cf-access",
          userId: verified.email ? `cf:${verified.email.toLowerCase()}` : "operator",
          role: "operator",
          email: verified.email,
        };
      }
    }
  }

  const operatorToken = env.VYRKYR_UI_TOKEN?.trim() ?? "";
  const signingSecret = resolveSigningSecret(env);

  if (operatorToken && (await verifyBearerToken(headers.get("authorization") ?? undefined, operatorToken))) {
    return {
      authenticated: true,
      mode: "bearer",
      userId: "operator",
      role: "operator",
    };
  }

  if (signingSecret) {
    const cookieAuth = await verifySignedSessionCookie(
      headers.get("cookie") ?? undefined,
      signingSecret,
    );
    if (cookieAuth.valid) {
      return {
        authenticated: true,
        mode: "cookie",
        userId: cookieAuth.userId,
        role: cookieAuth.role,
      };
    }
  }

  if (!operatorToken && !signingSecret && env.ALLOW_UNAUTHENTICATED === "true") {
    return { authenticated: true, mode: "open", userId: "operator", role: "operator" };
  }

  return { authenticated: false, mode: "cookie", userId: "", role: "user" };
}
