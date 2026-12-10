import test from "node:test";
import assert from "node:assert/strict";

test("account changes discard protected cached data", { timeout: 10000 }, async () => {
  const events = new EventTarget();
  let accountChanges = 0;
  events.addEventListener("mavis-auth-changed", () => accountChanges++);
  globalThis.dispatchEvent = events.dispatchEvent.bind(events);
  globalThis.MAVIS_SUPABASE = {
    url: "https://mavis-test.supabase.co",
    key: "sb_publishable_test_only",
  };
  let metadataReads = 0;
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const tokenFor = id => `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: id, aud: "authenticated", role: "authenticated", exp: expires })}.test`;
  const owner = "00000000-0000-4000-8000-000000000001";
  const denied = "00000000-0000-4000-8000-000000000002";
  globalThis.fetch = async (url, options = {}) => {
    assert.ok(String(url).startsWith(globalThis.MAVIS_SUPABASE.url));
    if (String(url).includes("/auth/v1/verify")) {
      const email = JSON.parse(options.body).email;
      const id = email === "owner@example.invalid" ? owner : denied;
      return new Response(JSON.stringify({
        access_token: tokenFor(id), refresh_token: `refresh-${id}`, expires_in: 3600, token_type: "bearer",
        user: { id, email, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2025-01-01T00:00:00Z" },
      }), { headers: { "content-type": "application/json" } });
    }
    assert.ok(String(url).includes("/rest/v1/mavis_meta"));
    metadataReads++;
    const authorized = new Headers(options.headers).get("authorization") === `Bearer ${tokenFor(owner)}`;
    return new Response(JSON.stringify(authorized ? [{ value: { protected: true } }] : []), { headers: { "content-type": "application/json" } });
  };
  const api = await import("../web/supabase-api.js");
  await api.verifyCode("owner@example.invalid", "11112222");
  assert.deepEqual(await api.supabaseApi("catalogo"), { protected: true });
  assert.deepEqual(await api.supabaseApi("catalogo"), { protected: true });
  assert.equal(metadataReads, 1);
  await api.verifyCode("denied@example.invalid", "33334444");
  await assert.rejects(() => api.supabaseApi("catalogo"), error => error.status === 403);
  assert.equal(metadataReads, 2);
  assert.equal(accountChanges, 1);
});
