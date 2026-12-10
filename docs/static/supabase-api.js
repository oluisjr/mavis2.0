import { createClient } from "./vendor/supabase.js?v=994b0baf9cb3";
import {
  buildPanel,
  buildMap,
  buildForecast,
  decodeCurve,
  comparable,
  recipeOverview,
} from "./supabase-analytics.js?v=994b0baf9cb3";
const config = globalThis.MAVIS_SUPABASE;
const client = createClient(config.url, config.key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
const cache = {
  user: null,
  catalog: null,
  recipes: new Map(),
  curves: new Map(),
  meta: new Map(),
};
client.auth.onAuthStateChange((_event, session) => {
  const next = session?.user.id ?? null;
  if (next !== cache.user) {
    const changed = cache.user !== null;
    cache.user = next;
    refreshData();
    if (changed) globalThis.dispatchEvent(new Event("mavis-auth-changed"));
  }
});
function fail(error) {
  throw Object.assign(
    new Error(error.message ?? "Não foi possível consultar o banco."),
    { status: error.status ?? 400 },
  );
}
function authFail(error) {
  const messages = {
    invalid_credentials: "E-mail ou senha incorretos.",
    email_not_confirmed: "Confirme seu e-mail antes de entrar.",
    otp_expired:
      "Código inválido ou expirado. Confira o código recebido ou solicite outro.",
    over_email_send_rate_limit:
      "Limite de envio de códigos atingido. Entre com sua senha ou tente mais tarde.",
    over_request_rate_limit:
      "Muitas tentativas. Aguarde um pouco antes de tentar novamente.",
    email_address_not_authorized:
      "O envio de códigos ainda não está liberado para este e-mail. Entre com sua senha.",
  };
  fail({
    ...error,
    message:
      messages[error.code] ??
      (error.status === 429
        ? messages.over_request_rate_limit
        : "Não foi possível entrar. Confira seus dados e tente novamente."),
  });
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
        "Esta conta ainda não tem acesso aos dados do MAVIS. Entre com o e-mail autorizado.",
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
export async function requestCode(email) {
  if (!config.otpReady)
    throw new Error(
      "Use e-mail e senha enquanto o acesso por código é configurado.",
    );
  const { error } = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false, emailRedirectTo: config.siteUrl },
  });
  if (error) authFail(error);
}
export async function verifyCode(email, token) {
  if (!/^[0-9]{6,10}$/.test(token))
    throw new Error("Digite somente o código numérico recebido por e-mail.");
  const { error } = await client.auth.verifyOtp({
    email,
    token,
    type: "email",
  });
  if (error) authFail(error);
}
export async function signInPassword(email, password) {
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) authFail(error);
}
export async function supabaseApi(path, options = {}) {
  if (options.signal?.aborted)
    throw new DOMException("Consulta cancelada.", "AbortError");
  if (path === "sessao") {
    if (options.method === "DELETE") {
      const { error } = await client.auth.signOut();
      if (error) fail(error);
      cache.catalog = null;
      cache.meta.clear();
      cache.recipes.clear();
      cache.curves.clear();
      return { autorizado: false };
    }
    const {
      data: { session },
    } = await client.auth.getSession();
    return { autorizado: Boolean(session), senha_configurada: true };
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
    const { mapPlan } = await import("./supabase-analytics.js?v=994b0baf9cb3");
    const plan = mapPlan(rows, target, sensor, cat),
      decoded = await curves(plan.needed);
    return buildMap(rows, target, sensor, cat, decoded);
  }
  throw new Error("Consulta não disponível no MAVIS.");
}
export async function historyRecords(params) {
  const { weldRecord } = await import("./supabase-analytics.js?v=994b0baf9cb3");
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
