import test from "node:test";
import assert from "node:assert/strict";
import { createHandler, digest, randomSecret, validateQuery } from "../supabase/functions/mavis-access/handler.js";

test("only fixed read tables, columns and filters pass the data gateway", () => {
  const base = "https://example.invalid/data?";
  const accepted = [
    "table=mavis_meta&select=value&key=eq.catalogo",
    "table=mavis_welds&select=*&recipe_id=eq.123&order=recorded_at.asc,weld_id.asc&offset=1000&limit=1000",
    "table=mavis_curves&select=weld_id,encoding,payload&weld_id=in.(1,2,3)",
    "table=mavis_welds&select=recorded_at,weld_id,score_curves&score_curves=not.is.null&recorded_at=gt.2026-01-01T00:00:00&recorded_at=lte.2026-01-02T00:00:00",
  ];
  for (const query of accepted) assert.ok(validateQuery(new URL(base + query)).table);
  for (const query of [
    "table=access_tokens", "table=rpc/mavis_token_gateway", "table=mavis_welds&select=*,auth.users(*)",
    "table=mavis_meta&key=eq.secret", "table=mavis_welds&limit=1001", "table=mavis_welds&or=(true)",
    "table=mavis_welds&recipe_id=in.(123);drop", "table=mavis_welds&order=not_a_column.asc",
  ]) assert.throws(() => validateQuery(new URL(base + query)));
});

test("primary token becomes a hash; data requires a server-confirmed session", async () => {
  const calls = [], key = "sb_secret_server_only";
  const handle = createHandler({ url: "https://server.invalid", secret: key, fetcher: async (input, options) => {
    calls.push({ input, options });
    assert.equal(options.headers.apikey, key);
    assert.equal(options.headers.Authorization, undefined);
    if (input.includes("/rpc/")) {
      const body = JSON.parse(options.body);
      if (body.p_action === "login") {
        assert.equal(body.p_payload.token_hash, await digest("MVS-test"));
        assert.match(body.p_session_hash, /^[a-f0-9]{64}$/);
        return Response.json({ status: 200, identity: { slot: 1 } });
      }
      if (body.p_action === "authorize_read") return Response.json({ status: 401, message: "Sessão encerrada." });
    }
    throw Error("Data must never be read after denial");
  } });
  const login = await handle(new Request("https://edge.invalid/login", { method: "POST", headers: { origin: "https://oluisjr.github.io" }, body: JSON.stringify({ token: "MVS-test" }) }));
  assert.equal(login.status, 200);
  const data = await login.json();
  assert.match(data.session, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(data).includes(key));
  assert.ok(!JSON.stringify(calls).includes('"MVS-test"'));
  const denied = await handle(new Request("https://edge.invalid/data?table=mavis_welds", { headers: { "x-mavis-session": data.session } }));
  assert.equal(denied.status, 401);
  assert.equal(calls.length, 2);
  const noSession = await handle(new Request("https://edge.invalid/data?table=mavis_welds"));
  assert.equal(noSession.status, 401); assert.equal(calls.length, 2);
  const foreign = await handle(new Request("https://edge.invalid/login", { method: "POST", headers: { origin: "https://attacker.invalid" }, body: "{}" }));
  assert.equal(foreign.status, 403);
});

test("session secrets contain 256 random bits and do not repeat", () => {
  const values = new Set(Array.from({ length: 100 }, () => randomSecret()));
  assert.equal(values.size, 100);
  for (const value of values) assert.match(value, /^[A-Za-z0-9_-]{43}$/);
});
