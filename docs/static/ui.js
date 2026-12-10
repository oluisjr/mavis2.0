export const $ = (id) => document.getElementById(id);
const decimals = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });
const percentage = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat("pt-BR");
const dateOnly = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });

export const showDate = (value) => dateOnly.format(new Date(`${value.slice(0, 10)}T12:00:00`));
export const showTime = (value) => `${showDate(value)} às ${value.slice(11, 16)}`;
export const fmt = (value) => value == null ? "—" : decimals.format(value);
export const count = (value) => integer.format(value);
export const leitura = (value, unit) => value == null ? "—" : `${fmt(value)} ${unit}`;

export function textoMudanca(mudanca, unidade) {
  if (!mudanca) return "Amostra insuficiente";
  if (mudanca.direcao === "estavel") return "Início e fim próximos";
  const nome = mudanca.direcao === "alta" ? "Alta" : "Queda";
  const valor = mudanca.percentual == null
    ? leitura(Math.abs(mudanca.delta), unidade)
    : percentage.format(Math.abs(mudanca.percentual) / 100);
  return `${nome} de ${valor}`;
}

export function formaCiclo(ciclo) {
  if (!ciclo) return "Amostra insuficiente";
  return {
    alta: "Patamar em alta", queda: "Patamar em queda", estavel: "Patamar próximo",
    sobe_recua: "Sobe e recua", cai_recupera: "Cai e recupera",
  }[ciclo.forma];
}

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function feedback(id, text = "") {
  $(id).textContent = text;
  $(id).hidden = !text;
}

export async function api(path, options = {}) {
  if (globalThis.MAVIS_SUPABASE) {
    const { supabaseApi } = await import("./supabase-api.js?v=994b0baf9cb3");
    return supabaseApi(path, options);
  }
  if (globalThis.MAVIS_STATIC) {
    const { staticApi } = await import("./pages-api.js?v=994b0baf9cb3");
    return staticApi(path, options);
  }
  const response = await fetch(`/api/${path}`, {
    ...options, headers: { "Content-Type": "application/json", ...options.headers },
  });
  const payload = await response.json();
  if (!response.ok) {
    const message = typeof payload.detail === "string" ? payload.detail : "Confira os filtros e tente novamente.";
    throw Object.assign(new Error(message), { status: response.status });
  }
  return payload;
}

export function tableRow(...cells) {
  const row = element("tr");
  for (const entry of cells) {
    const cell = element("td");
    if (entry instanceof Node) cell.append(entry);
    else cell.textContent = entry ?? "—";
    row.append(cell);
  }
  return row;
}
