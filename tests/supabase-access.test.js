import test from "node:test";
import assert from "node:assert/strict";

test("token sessions isolate caches, never send email, and clear revoked access", async () => {
  const events = new EventTarget();
  let changes = 0;
  events.addEventListener("mavis-auth-changed", () => changes++);
  globalThis.dispatchEvent = events.dispatchEvent.bind(events);
  const saved = new Map();
  globalThis.sessionStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
  globalThis.MAVIS_SUPABASE = { url: "https://mavis-test.supabase.co", key: "sb_publishable_test" };
  const sessions = { first: "a".repeat(43), second: "b".repeat(43) };
  let reads = 0, revoked = false;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input), headers = new Headers(options.headers);
    assert.ok(url.pathname.startsWith("/functions/v1/mavis-access/"));
    assert.ok(!url.pathname.includes("auth/v1"));
    const path = url.pathname.split("/").at(-1);
    if (path === "login") {
      const token = JSON.parse(options.body).token;
      if (!sessions[token]) return Response.json({ message: "Token inválido ou desativado." }, { status: 401 });
      return Response.json({ session: sessions[token], expires_at: "2099-01-01T00:00:00Z", identity: { slot: token === "first" ? 1 : 2, label: token, permission: "viewer" } });
    }
    const session = headers.get("x-mavis-session");
    assert.ok(Object.values(sessions).includes(session));
    assert.equal(headers.get("authorization"), null);
    if (revoked) return Response.json({ message: "Token desativado." }, { status: 401 });
    if (path === "session") return Response.json({ identity: { slot: 1, label: "first" } });
    if (path === "logout") return Response.json({ ok: true });
    if (path === "data") {
      assert.equal(url.searchParams.get("table"), "mavis_meta");
      assert.equal(url.searchParams.get("key"), "eq.catalogo");
      reads++;
      return Response.json([{ value: { owner: session } }]);
    }
    throw Error(`Unexpected route: ${path}`);
  };
  const api = await import("../web/supabase-api.js");
  assert.equal((await api.supabaseApi("sessao")).autorizado, false);
  await assert.rejects(() => api.signInToken("wrong"), /Token inválido/);
  await api.signInToken("first");
  assert.equal((await api.supabaseApi("catalogo")).owner, sessions.first);
  await api.supabaseApi("catalogo"); assert.equal(reads, 1);
  assert.ok(![...saved.values()].some(value => value.includes('"token":"first"')));
  await api.signInToken("second");
  assert.equal((await api.supabaseApi("catalogo")).owner, sessions.second);
  assert.equal(reads, 2);
  revoked = true;
  await assert.rejects(() => api.accessRequest("session"), /Token desativado/);
  assert.equal(changes, 1);
  assert.equal(api.accessIdentity(), null);
  assert.equal(saved.size, 0);
  assert.equal((await api.supabaseApi("sessao")).autorizado, false);
});
