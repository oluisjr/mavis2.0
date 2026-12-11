const ORIGIN = "https://oluisjr.github.io";
const TABLES = {
  mavis_meta: ["key", "value"],
  mavis_welds: ["weld_id", "recipe_id", "recorded_at", "material_in", "material_out", "measp", "points", "source", "thickness_in", "thickness_out", "width_in", "width_out", "means", "features", "score_curves", "score_mean"],
  mavis_curves: ["weld_id", "encoding", "payload"],
  mavis_maintenance: ["record_id", "recorded_at", "component", "payload"],
};
const encoder = new TextEncoder();
export async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export function randomSecret(prefix = "") {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return prefix + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
export function validateQuery(url) {
  const table = url.searchParams.get("table");
  if (!Object.hasOwn(TABLES, table)) throw Error("Consulta não permitida.");
  const query = new URLSearchParams(url.searchParams);
  query.delete("table");
  if (query.toString().length > 6000) throw Error("Consulta muito extensa.");
  for (const [key, value] of query) {
    if (key === "select") {
      if (value !== "*" && !value.split(",").every(c => TABLES[table].includes(c))) throw Error("Campos não permitidos.");
    } else if (key === "order") {
      if (!value.split(",").every(c => {
        const [column, direction, extra] = c.split(".");
        return TABLES[table].includes(column) && ["asc", "desc"].includes(direction) && !extra;
      })) throw Error("Ordem não permitida.");
    } else if (["offset", "limit"].includes(key)) {
      if (!/^\d{1,8}$/.test(value) || (key === "limit" && (+value < 1 || +value > 1000))) throw Error("Limite inválido.");
    } else if (key === "key" && table === "mavis_meta") {
      if (!/^eq\.(catalogo|manutencao|validacao)$/.test(value)) throw Error("Referência inválida.");
    } else if (key === "recorded_at" && table === "mavis_welds") {
      if (!/^(gt|gte|lt|lte|eq)\.\d{4}-\d{2}-\d{2}T[\d:.Z+-]+$/.test(value)) throw Error("Data inválida.");
    } else if (key === "score_curves" && table === "mavis_welds") {
      if (value !== "not.is.null") throw Error("Filtro inválido.");
    } else if (["weld_id", "recipe_id", "material_in", "material_out", "measp"].includes(key) && TABLES[table].includes(key)) {
      if (!/^eq\.\d+$/.test(value) && !/^in\.\(\d+(,\d+){0,499}\)$/.test(value)) throw Error("Identificação inválida.");
    } else throw Error("Filtro não permitido.");
  }
  if (!query.has("limit")) query.set("limit", "1000");
  return { table, query };
}

export function createHandler({ url, secret, fetcher = fetch }) {
  const serverHeaders = { apikey: secret, "Content-Type": "application/json" };
  if (!secret.startsWith("sb_secret_")) serverHeaders.Authorization = `Bearer ${secret}`;
  return async request => {
    const origin = request.headers.get("origin");
    const headers = {
      "Content-Type": "application/json", "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": ORIGIN, "Vary": "Origin",
      "Access-Control-Allow-Headers": "content-type,apikey,x-mavis-session",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Expose-Headers": "content-range,range-unit",
      "X-Content-Type-Options": "nosniff",
    };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
    if (origin && origin !== ORIGIN) return reply({ message: "Origem não permitida." }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const ip = (request.headers.get("x-forwarded-for") || "não informado").split(",").at(-1).trim().slice(0, 100);
    const agent = (request.headers.get("user-agent") || "não informado").slice(0, 300);
    const path = new URL(request.url).pathname.split("/").at(-1);
    const rpc = async (action, sessionHash, payload = {}) => {
      const res = await fetcher(`${url}/rest/v1/rpc/mavis_token_gateway`, {
        method: "POST", headers: serverHeaders,
        body: JSON.stringify({ p_action: action, p_session_hash: sessionHash, p_payload: payload, p_ip: ip, p_agent: agent }),
      });
      if (!res.ok) throw Error("Servidor de acesso indisponível.");
      return res.json();
    };
    try {
      if (!secret) return reply({ message: "Acesso ainda não configurado." }, 503);
      if (path === "login" && request.method === "POST") {
        const text = await request.text();
        if (text.length > 1024) return reply({ message: "Token inválido." }, 400);
        const { token } = JSON.parse(text);
        if (typeof token !== "string" || token.length > 200) return reply({ message: "Token inválido." }, 400);
        const session = randomSecret();
        const data = await rpc("login", await digest(session), { token_hash: await digest(token.trim()) });
        if (data.status !== 200) return reply({ message: data.message }, data.status);
        return reply({ ...data, session });
      }
      const session = request.headers.get("x-mavis-session") || "";
      if (!/^[A-Za-z0-9_-]{43}$/.test(session)) return reply({ message: "Entre com seu token para continuar." }, 401);
      const hash = await digest(session);
      if ((path === "checks" && request.method === "GET") || (path === "check" && request.method === "POST")) {
        const params = new URL(request.url).searchParams;
        const body = path === "check" ? await request.text() : "";
        if (body.length > 4096) return reply({ message: "Formulário muito extenso." }, 400);
        const payload = path === "checks" ? { dia: params.get("dia"), receita: params.get("receita") } : JSON.parse(body);
        const response = await fetcher(`${url}/rest/v1/rpc/mavis_operation_checks`, {
          method: "POST", headers: serverHeaders,
          body: JSON.stringify({ p_action: path === "checks" ? "read" : "record", p_session_hash: hash,
            p_payload: payload, p_ip: ip, p_agent: agent }),
        });
        if (!response.ok) throw Error("Registro de verificações indisponível.");
        const data = await response.json();
        return reply(data, data.status);
      }
      if (path === "data" && request.method === "GET") {
        const { table, query } = validateQuery(new URL(request.url));
        const allowed = await rpc("authorize_read", hash, { table, query: query.toString() });
        if (allowed.status !== 200) return reply({ message: allowed.message }, allowed.status);
        const result = await fetcher(`${url}/rest/v1/${table}?${query}`, { headers: serverHeaders });
        if (!result.ok) return reply({ message: "Não foi possível consultar os dados." }, result.status);
        for (const key of ["content-range", "range-unit"]) if (result.headers.has(key)) headers[key] = result.headers.get(key);
        return new Response(result.body, { status: result.status, headers });
      }
      const actions = { session: "session", logout: "logout", history: "history", tokens: "tokens", update: "update_token", rotate: "rotate_token" };
      if (!Object.hasOwn(actions, path) || !["GET", "POST"].includes(request.method)) return reply({ message: "Operação não permitida." }, 405);
      if (["logout", "update", "rotate"].includes(path) && request.method !== "POST") return reply({ message: "Use o formulário do aplicativo." }, 405);
      let payload = {};
      if (request.method === "POST") {
        const text = await request.text();
        if (text.length > 4096) return reply({ message: "Formulário muito extenso." }, 400);
        payload = text ? JSON.parse(text) : {};
      } else if (path === "history") payload.slot = new URL(request.url).searchParams.get("slot") || "";
      if (["history", "update", "rotate"].includes(path) && payload.slot && !/^[1-5]$/.test(String(payload.slot))) return reply({ message: "Escolha um dos cinco tokens." }, 400);
      let newToken;
      if (path === "rotate") {
        newToken = randomSecret(`MVS-${String(payload.slot).padStart(2, "0")}-`);
        payload = { slot: payload.slot, token_hash: await digest(newToken) };
      }
      const data = await rpc(actions[path], hash, payload);
      if (data.status !== 200) return reply({ message: data.message }, data.status);
      return reply(newToken ? { ...data, token: newToken } : data);
    } catch (error) {
      const clientError = error instanceof SyntaxError || /inválid|permitid|extens|Limite/.test(error.message);
      return reply({ message: clientError ? "Confira os dados informados." : "Acesso indisponível. Tente novamente em instantes." }, clientError ? 400 : 503);
    }
  };
}
