import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import {
  verifyBearerToken,
  verifyCloudflareAccessJwt,
  createJwksResolver,
} from "../src/security/auth.ts";
import { SlidingWindowRateLimiter } from "../src/security/rateLimiter.ts";
import { redactSecrets } from "../src/security/redact.ts";
import {
  resolveSafeWorkspacePath,
  listWorkspaceEntries,
  readSafeWorkspaceFile,
} from "../src/security/workspaceJail.ts";

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  kid: string,
): string {
  const header = { alg: "RS256", typ: "JWT", kid };
  const encode = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput = `${encode(header)}.${encode(payload)}`;
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(signingInput), privateKey)
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

describe("Security primitives", () => {
  it("verifyBearerToken performs strict constant-time validation", () => {
    const secret = "vyrkyr-super-secret-token-123";
    assert.equal(verifyBearerToken(`Bearer ${secret}`, secret), true);
    assert.equal(verifyBearerToken(`bearer ${secret}`, secret), true);
    assert.equal(verifyBearerToken(`Bearer ${secret}x`, secret), false);
    assert.equal(verifyBearerToken("Bearer short", secret), false);
    assert.equal(verifyBearerToken(undefined, secret), false);
    assert.equal(verifyBearerToken(`Bearer ${secret}`, ""), false);
  });

  it("verifyCloudflareAccessJwt validates RS256 signature, issuer, audience, and expiry", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const jwk = publicKey.export({ format: "jwk" });
    const kid = "cf-test-kid-1";
    const teamDomain = "vyrkyr-test.cloudflareaccess.com";
    const audience = "aud-vyrkyr-123";

    const resolver = createJwksResolver({
      fetchImpl: async () =>
        new Response(JSON.stringify({ keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    const now = Math.floor(Date.now() / 1000);
    const validToken = signRs256Jwt(
      {
        iss: `https://${teamDomain}`,
        aud: [audience],
        exp: now + 300,
        iat: now - 10,
        email: "operator@vyrkyr.dev",
      },
      privateKey,
      kid,
    );

    const ok = await verifyCloudflareAccessJwt(validToken, {
      teamDomain,
      audience,
      getJwks: resolver,
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.email, "operator@vyrkyr.dev");

    // Wrong audience
    const wrongAud = signRs256Jwt(
      { iss: `https://${teamDomain}`, aud: ["other-aud"], exp: now + 300 },
      privateKey,
      kid,
    );
    assert.equal(
      (await verifyCloudflareAccessJwt(wrongAud, { teamDomain, audience, getJwks: resolver })).valid,
      false,
    );

    // Expired token
    const expired = signRs256Jwt(
      { iss: `https://${teamDomain}`, aud: [audience], exp: now - 60 },
      privateKey,
      kid,
    );
    assert.equal(
      (await verifyCloudflareAccessJwt(expired, { teamDomain, audience, getJwks: resolver })).valid,
      false,
    );

    // Tampered payload
    const [h, , s] = validToken.split(".");
    const tampered = `${h}.${Buffer.from(JSON.stringify({ iss: `https://${teamDomain}`, aud: [audience], exp: now + 999, email: "evil@attacker" })).toString("base64url")}.${s}`;
    assert.equal(
      (await verifyCloudflareAccessJwt(tampered, { teamDomain, audience, getJwks: resolver })).valid,
      false,
    );
  });

  it("SlidingWindowRateLimiter enforces request ceilings and resets after window", () => {
    let fakeNow = 10_000;
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 3,
      windowMs: 1_000,
      now: () => fakeNow,
    });

    assert.equal(limiter.check("10.0.0.1").allowed, true);
    assert.equal(limiter.check("10.0.0.1").allowed, true);
    assert.equal(limiter.check("10.0.0.1").allowed, true);
    const blocked = limiter.check("10.0.0.1");
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0);
    assert.equal(limiter.check("10.0.0.2").allowed, true);

    fakeNow += 1_050;
    assert.equal(limiter.check("10.0.0.1").allowed, true);
  });

  it("redactSecrets scrubs API keys and bearer credentials", () => {
    const raw =
      "Authorization: Bearer super-secret-token-xyz key=sk-abc123456789012345678 AIzaSyD1234567890abcdefg omni-1234567890abcdef";
    const cleaned = redactSecrets(raw);
    assert.ok(!cleaned.includes("super-secret-token-xyz"));
    assert.ok(!cleaned.includes("sk-abc123456789012345678"));
    assert.ok(!cleaned.includes("AIzaSyD1234567890abcdefg"));
    assert.ok(!cleaned.includes("omni-1234567890abcdef"));
  });

  it("workspaceJail blocks traversal, secret files, and escaping symlinks", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vyrkyr-jail-"));
    const ws = path.join(tmpRoot, "workspace");
    const outside = path.join(tmpRoot, "secret.txt");
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, "IDENTITY.md"), "# Vyrkyr AI");
    fs.writeFileSync(path.join(ws, ".env"), "SECRET=123");
    fs.writeFileSync(outside, "OUTSIDE_SECRET");
    fs.symlinkSync(outside, path.join(ws, "escape-link.txt"));

    assert.ok(resolveSafeWorkspacePath(ws, "IDENTITY.md").endsWith("IDENTITY.md"));
    assert.equal(readSafeWorkspaceFile(ws, "IDENTITY.md").content, "# Vyrkyr AI");

    assert.throws(() => resolveSafeWorkspacePath(ws, "../secret.txt"));
    assert.throws(() => resolveSafeWorkspacePath(ws, ".env"));
    assert.throws(() => resolveSafeWorkspacePath(ws, "escape-link.txt"));

    const entries = listWorkspaceEntries(ws);
    assert.deepEqual(
      entries.map((e) => e.path),
      ["IDENTITY.md"],
    );

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
});
