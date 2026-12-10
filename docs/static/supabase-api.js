import { createClient } from "./vendor/supabase.js?v=33c7ab4ce51d";
import {
  buildPanel,
  buildMap,
  buildForecast,
  decodeCurve,
  comparable,
  recipeOverview,
} from "./supabase-analytics.js?v=33c7ab4ce51d";
const config = globalThis.MAVIS_SUPABASE;
const endpoint = `${config.url}/functions/v1/mavis-access`;
const storageKey = "mavis-token-session-v1";
let current = null;
try { current = JSON.parse(globalThis.sessionStorage?.getItem(storageKey) || "null"); } catch { /* armazenamento indisponível */ }
let generation = 0;
function remember(value, notify = false) {
  current = value;
  generation++;
  refreshData();
  try {
    if (value) globalThis.sessionStorage?.setItem(storageKey, JSON.stringify(value));
    else globalThis.sessionStorage?.removeItem(storageKey);
  } catch { /* a sessão continua somente nesta página */ }
  if (notify) globalThis.dispatchEvent?.(new Event("mavis-auth-changed"));
}
async function gateway(path, options = {}) {
  const revision = generation;
  const response = await fetch(`${endpoint}/${path}`, {
    ...options,
    headers: { apikey: config.key, "Content-Type": "application/json",
      ...(current ? { "x-mavis-session": current.session } : {}), ...options.headers },
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "login" && revision === generation) remember(null, true);
    fail({ message: data.message || "Não foi possível consultar o MAVIS.", status: response.status });
  }
  if (revision !== generation && path !== "login") throw new DOMException("Sessão alterada.", "AbortError");
  return data;
}
// O SDK é usado somente para montar consultas. Toda leitura passa pela função
// autenticada; nenhuma chave de servidor nem token de acesso vai ao PostgREST.
const client = createClient(config.url, config.key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: async (input, options = {}) => {
    const source = new URL(typeof input === "string" ? input : input.url || String(input));
    const table = source.pathname.split("/").at(-1);
    const query = new URLSearchParams(source.search);
    query.set("table", table);
    const revision = generation;
    const response = await fetch(`${endpoint}/data?${query}`, {
      method: "GET", signal: options.signal, cache: "no-store",
      headers: { apikey: config.key, "x-mavis-session": current?.session || "" },
    });
    if (response.status === 401 && revision === generation) remember(null, true);
    if (revision !== generation) throw new DOMException("Sessão alterada.", "AbortError");
    return response;
  } },
});
const cache = { catalog: null, recipes: new Map(), curves: new Map(), meta: new Map() };
function fail(error) {
  throw Object.assign(
    new Error(error.message ?? "Não foi possível consultar o banco."),
    { status: error.status ?? 400 },
  );
}
async function result(query) {
  const r = await query;
  if (r.error) {
    if ([401, 403].includes(r.status)) refreshData();
    fail({ ...r.error, status: r.status });
  }
  return r.data;
}
async function metadata(key) {
  if (cache.meta.has(key)) return cache.meta.get(key);
  const rows = await result(
    client.from("mavis_meta").select("value").eq("key", key),
  );
  if (!rows.length)
    throw Object.assign(
      new Error(
        "Este token não tem acesso aos dados do MAVIS.",
      ),
      { status: 403 },
    );
  cache.meta.set(key, rows[0].value);
  return rows[0].value;
}
async function catalog() {
  if (!cache.catalog) cache.catalog = await metadata("catalogo");
  return cache.catalog;
}
export async function recipeRows(recipe) {
  if (cache.recipes.has(recipe)) return cache.recipes.get(recipe);
  const all = [];
  for (let from = 0; ; from += 1000) {
    const rows = await result(
      client
        .from("mavis_welds")
        .select("*")
        .eq("recipe_id", recipe)
        .order("recorded_at")
        .order("weld_id")
        .range(from, from + 999),
    );
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  cache.recipes.set(recipe, all);
  return all;
}
async function targetRow(id) {
  for (const rows of cache.recipes.values()) {
    const row = rows.find((r) => r.weld_id === id);
    if (row) return row;
  }
  const rows = await result(
    client.from("mavis_welds").select("*").eq("weld_id", id).limit(1),
  );
  if (!rows.length)
    throw Object.assign(new Error("Solda não encontrada."), { status: 404 });
  return rows[0];
}
async function curves(rows) {
  const cat = await catalog(),
    missing = [...new Set(rows.map((r) => r.weld_id))].filter(
      (id) => !cache.curves.has(id),
    );
  if (missing.length) {
    const records = await result(
      client
        .from("mavis_curves")
        .select("weld_id,encoding,payload")
        .in("weld_id", missing),
    );
    for (const row of records)
      cache.curves.set(row.weld_id, await decodeCurve(row, cat));
    if (records.length !== missing.length)
      throw new Error(
        "Uma curva ainda não foi importada. Atualize a consulta após a importação.",
      );
  }
  return cache.curves;
}
function filtered(rows, q) {
  const start = q.get("inicio"),
    end = q.get("fim");
  if (start && end && start > end)
    throw new Error("A data inicial deve vir antes da data final.");
  return rows.filter(
    (r) =>
      (!q.get("entrada") || String(r.material_in) === q.get("entrada")) &&
      (!q.get("saida") || String(r.material_out) === q.get("saida")) &&
      (!start || r.recorded_at.slice(0, 10) >= start) &&
      (!end || r.recorded_at.slice(0, 10) <= end),
  );
}
async function forecast(target, validation) {
  const origin = target.recorded_at;
  const lower = new Date(Date.parse(origin + "Z") - 8 * 3600000)
    .toISOString()
    .slice(0, 19);
  const rows = await result(
    client
      .from("mavis_welds")
      .select("recorded_at,weld_id,score_curves")
      .not("score_curves", "is", null)
      .gt("recorded_at", lower)
      .lte("recorded_at", origin)
      .order("recorded_at", { ascending: false })
      .order("weld_id", { ascending: false })
      .limit(8),
  );
  return buildForecast(validation, origin, rows);
}
export async function signInToken(token) {
  const data = await gateway("login", { method: "POST", body: JSON.stringify({ token: token.trim() }) });
  remember(data);
  return data;
}
export function accessIdentity() { return current?.identity ?? null; }
export async function accessRequest(path, body) {
  return gateway(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
}
export async function supabaseApi(path, options = {}) {
  if (options.signal?.aborted)
    throw new DOMException("Consulta cancelada.", "AbortError");
  if (path === "sessao") {
    if (options.method === "DELETE") {
      if (!current) return { autorizado: false };
      await gateway("logout", { method: "POST", body: "{}" });
      remember(null);
      return { autorizado: false };
    }
    if (!current || Date.parse(current.expires_at) <= Date.now()) {
      remember(null);
      return { autorizado: false, senha_configurada: true };
    }
    const data = await gateway("session");
    current.identity = data.identity;
    return { autorizado: true, senha_configurada: true, identity: data.identity };
  }
  if (path === "catalogo") return catalog();
  if (path === "manutencao") return metadata("manutencao");
  const u = new URL(path, "https://mavis.invalid/");
  if (u.pathname === "/painel/executivo") {
    const cat = await catalog(),
      recipe = Number(u.searchParams.get("receita"));
    const all = await recipeRows(recipe),
      rows = filtered(all, u.searchParams),
      candidates = rows.filter((r) => r.points > 0);
    const id = u.searchParams.get("solda"),
      target = id
        ? candidates.find((r) => r.weld_id === Number(id))
        : candidates.at(-1);
    if (id && !target)
      throw Object.assign(
        new Error("Solda com curva fora do recorte informado."),
        { status: 404 },
      );
    if (!target)
      return {
        soldas: rows.length,
        selecionada: null,
        opcoes: [],
        previsao: null,
      };
    const validation = await metadata("validacao");
    const [decoded, prediction] = await Promise.all([
      curves([...comparable(all, target).slice(-30), target]),
      forecast(target, validation),
    ]);
    return {
      ...buildPanel(rows, all, target, cat, decoded, prediction, validation),
      receita_analise: recipeOverview(all, target, cat),
    };
  }
  const map = u.pathname.match(/^\/soldas\/(\d+)\/mapa$/);
  if (map) {
    const cat = await catalog(),
      target = await targetRow(Number(map[1])),
      sensor = u.searchParams.get("sensor");
    if (!cat.sensores.some((s) => s.id === sensor))
      throw new Error("Sensor inválido.");
    const rows = await recipeRows(target.recipe_id);
    const { mapPlan } = await import("./supabase-analytics.js?v=33c7ab4ce51d");
    const plan = mapPlan(rows, target, sensor, cat),
      decoded = await curves(plan.needed);
    return buildMap(rows, target, sensor, cat, decoded);
  }
  throw new Error("Consulta não disponível no MAVIS.");
}
export async function historyRecords(params) {
  const { weldRecord } = await import("./supabase-analytics.js?v=33c7ab4ce51d");
  return filtered(await recipeRows(Number(params.get("receita"))), params)
    .slice()
    .reverse()
    .map(weldRecord);
}
export function refreshData() {
  cache.catalog = null;
  cache.meta.clear();
  cache.recipes.clear();
  cache.curves.clear();
}
