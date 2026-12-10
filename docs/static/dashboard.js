import {
  $,
  api,
  element,
  fmt,
  count,
  showDate,
  showTime,
  tableRow,
} from "./ui.js?v=59c279e44daf";
import { mapaCurvas, perfil, painelPeriodos } from "./charts.js?v=59c279e44daf";
import { drawComparisons, drawOscillation } from "./comparisons.js?v=59c279e44daf";
import { drawRecipe } from "./recipe-panel.js?v=59c279e44daf";

const percent = new Intl.NumberFormat("pt-BR", {
  style: "percent",
  maximumFractionDigits: 2,
});
const pct = (v) => (v == null ? "—" : percent.format(v));
const state = {
  catalog: null,
  panel: null,
  sensor: "CORRENTE",
  request: null,
  mapRequest: null,
  revision: 0,
  mapRevision: 0,
  map: null,
  maintenance: null,
  detailsDirty: true,
  can3D: true,
};
const color = {
  CORRENTE: "#17866d",
  PRESSAO_SOLDA: "#ba7843",
  VELOCIDADE: "#477fa1",
  PRESSAO_MARTELADOR: "#8b7aa7",
};
const statuses = {
  elevada: "Tendência de oscilação elevada",
  pico: "Pico local em atenção",
  perfil: "Perfil deslocado da referência",
  atencao: "Acompanhar a oscilação",
  insuficiente: "Histórico insuficiente para triagem",
  normal: "Triagem dentro dos critérios",
};
const active = () => state.catalog.sensores.find((s) => s.id === state.sensor);
function message(id, text = "") {
  $(id).textContent = text;
  $(id).hidden = !text;
}
function append(parent, tag, cls, text) {
  const n = element(tag, cls, text);
  parent.append(n);
  return n;
}
function spark(data) {
  const values = data.filter((p) => p.valor != null);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 90 35");
  svg.setAttribute("aria-hidden", "true");
  if (values.length < 2) return svg;
  const lo = Math.min(...values.map((v) => v.valor)),
    hi = Math.max(...values.map((v) => v.valor));
  const line = document.createElementNS(svg.namespaceURI, "path");
  line.setAttribute(
    "d",
    values
      .map(
        (v, i) =>
          `${i ? "L" : "M"}${((i / (values.length - 1)) * 88 + 1).toFixed(2)},${(32 - ((v.valor - lo) / (hi - lo || 1)) * 28).toFixed(2)}`,
      )
      .join(" "),
  );
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "1.5");
  svg.append(line);
  return svg;
}
function query() {
  return new URLSearchParams(
    [...new FormData($("filters"))].filter(([, v]) => v),
  );
}
function materialOptions() {
  const rec = state.catalog.receitas.find(
    (r) => String(r.id) === $("recipe").value,
  );
  for (const [id, field] of [
    ["entry", "entradas"],
    ["exit", "saidas"],
  ]) {
    const options =
      rec?.[field] ??
      [...new Set(state.catalog.receitas.flatMap((r) => r[field]))].sort(
        (a, b) => a - b,
      );
    const old = $(id).value;
    $(id).replaceChildren(
      new Option("Todos", ""),
      ...options.map((v) => new Option(String(v), String(v))),
    );
    if (options.includes(Number(old)) && old !== "") $(id).value = old;
  }
}
function drawSensors() {
  $("sensors").replaceChildren(
    ...state.catalog.sensores.map((s) => {
      const i = state.panel.indicadores[s.id],
        b = element(
          "button",
          `sensor${s.id === state.sensor ? " active" : ""}`,
        );
      b.type = "button";
      b.setAttribute("aria-pressed", String(s.id === state.sensor));
      append(b, "div", "name", s.nome);
      const values = append(b, "div", "value");
      append(values, "strong", null, fmt(i.media));
      append(values, "span", "unit", s.unidade);
      values.append(spark(i.graficos.solda));
      const support = append(b, "p", "support");
      support.textContent = i.comparaveis
        ? `${count(i.fora)} de ${count(i.comparaveis)} pontos fora da faixa`
        : `${count(i.graficos.solda.length)} pontos · referência insuficiente`;
      append(b, "p", "status", statuses[i.triagem.estado]);
      b.addEventListener("click", () => {
        if (state.sensor === s.id) return;
        state.sensor = s.id;
        drawSensors();
        renderSensor();
      });
      return b;
    }),
  );
}
function changeText(change, unit, type = "oscilação") {
  if (!change) return `Histórico insuficiente para comparar a ${type}.`;
  const interval = change.ic_delta ?? change.ic95;
  const delta = change.delta;
  const value =
    change.percentual == null
      ? `${fmt(Math.abs(delta))} ${unit}`
      : pct(Math.abs(change.percentual) / 100);
  if (delta === 0 && interval?.[0] === 0 && interval?.[1] === 0)
    return `A ${type} se manteve estável entre o início e o fim.`;
  if (interval && interval[0] <= 0 && interval[1] >= 0)
    return `A ${type} variou ${delta < 0 ? "−" : "+"}${value}, com direção inconclusiva.`;
  if (change.direcao === "estavel" || delta === 0)
    return `A ${type} se manteve próxima entre o início e o fim.`;
  return `A ${type} apresentou ${delta > 0 ? "alta" : "queda"} de ${value}.`;
}
function executiveReading() {
  const sensors = state.catalog.sensores;
  const candidates = sensors
    .map((s) => ({
      sensor: s,
      change: state.panel.indicadores[s.id].tendencia_media,
    }))
    .filter((item) => item.change?.percentual != null)
    .sort(
      (a, b) => Math.abs(b.change.percentual) - Math.abs(a.change.percentual),
    );
  const leading = candidates[0];
  $("executive-summary").textContent = leading
    ? `${leading.sensor.nome}: ${changeText(leading.change, leading.sensor.unidade, "média")} ${fmt(leading.change.inicial)} → ${fmt(leading.change.final)} ${leading.sensor.unidade}, comparando ${leading.change.por_grupo} soldas em cada grupo. IC95% da diferença: ${leading.change.ic95.map(fmt).join(" a ")} ${leading.sensor.unidade}. Maior variação percentual observada entre os sensores.`
    : "O recorte ainda não reúne soldas comparáveis suficientes para afirmar uma mudança nas médias. As leituras medidas estão disponíveis abaixo.";
  const investigate = sensors.filter((s) =>
    ["elevada", "pico", "perfil"].includes(
      state.panel.indicadores[s.id].triagem.estado,
    ),
  );
  $("executive-attention").textContent = investigate.length
    ? `Prioridade de verificação: ${investigate.map((s) => s.nome.toLocaleLowerCase("pt-BR")).join(", ")}. Confira as evidências dos sensores; a triagem não confirma a causa da falha.`
    : "Nenhum sinal elevado de triagem pelos critérios atuais. Variações inconclusivas continuam indicadas em cada sensor.";
}
function stats() {
  const s = active(),
    i = state.panel.indicadores[s.id];
  $("statistics-scope").textContent = `${s.nome} · ${s.unidade}`;
  $("stats").replaceChildren();
  const global = append($("stats"), "article", "glass stat");
  append(global, "span", "eyebrow", "OSCILAÇÃO GLOBAL");
  append(global, "h3", null, changeText(i.global, s.unidade));
  if (i.global) {
    append(
      global,
      "p",
      null,
      `${fmt(i.global.inicial)} → ${fmt(i.global.final)} ${s.unidade}. Comparação dos primeiros e últimos ${i.global.intervalos} dias válidos do recorte.`,
    );
    append(
      global,
      "div",
      "meta",
      `P90 diário da oscilação local P99 · ${i.global.ic_delta ? `IC 95% do delta ${i.global.ic_delta.map(fmt).join(" a ")} ${s.unidade}` : "IC indisponível"}`,
    );
  }
  const recent = append($("stats"), "article", "glass stat");
  append(recent, "span", "eyebrow", "OSCILAÇÃO ENTRE SOLDAS");
  const c = i.por_solda;
  append(
    recent,
    "h3",
    null,
    c
      ? c.por_solda == null
        ? `${fmt(c.delta_por_solda)} ${s.unidade} por solda`
        : `${c.por_solda > 0 ? "+" : ""}${pct(c.por_solda / 100)} por solda`
      : "Histórico comparável insuficiente",
  );
  append(recent, "p", null, changeText(c, s.unidade));
  append(
    recent,
    "div",
    "meta",
    `Até 30 curvas anteriores + selecionada · Mesma receita, materiais e MeasP. ${c ? `IC 95% do delta ${c.ic_delta?.map(fmt).join(" a ") ?? "indisponível"} ${s.unidade}` : ""}`,
  );
  const distribution = append($("stats"), "article", "glass stat");
  append(distribution, "span", "eyebrow", "DISTRIBUIÇÃO NA SOLDA");
  append(
    distribution,
    "h3",
    null,
    `${state.panel.selecionada.pontos} pontos do ciclo`,
  );
  const dl = append(distribution, "dl");
  for (const [label, key] of [
    ["Mediana", "mediana"],
    ["Desvio padrão", "desvio_padrao"],
    ["P05", "p05"],
    ["P95", "p95"],
  ]) {
    const v = append(dl, "div");
    append(v, "dt", null, label);
    append(v, "dd", null, fmt(i.estatisticas[key]));
  }
  append(
    distribution,
    "div",
    "meta",
    `Valores em ${s.unidade} · Pico local ${fmt(i.triagem.pico)} ${s.unidade} · Referência do pico ${fmt(i.triagem.limite_pico)} ${s.unidade}`,
  );
}
async function renderSensor() {
  const s = active(),
    i = state.panel.indicadores[s.id],
    selected = state.panel.selecionada;
  $("active-sensor").textContent = `${s.nome} (${s.unidade})`;
  $("finding-title").textContent = i.comparaveis
    ? `${count(i.comparaveis - i.fora)} de ${count(i.comparaveis)} pontos na faixa histórica`
    : "Comparação histórica em formação";
  const outside = i.graficos.solda.filter(
    (v) =>
      v.valor != null && v.p05 != null && (v.valor < v.p05 || v.valor > v.p95),
  );
  $("finding").textContent = !i.comparaveis
    ? "A faixa P05–P95 requer ao menos 12 curvas anteriores comparáveis por posição."
    : outside.length
      ? `${outside.length === 1 ? "Um ponto ficou" : `${count(outside.length)} pontos ficaram`} fora da faixa P05–P95. ${outside.length === 1 ? "No" : "O primeiro foi no"} ponto ${outside[0].ponto}, foram registrados ${fmt(outside[0].valor)} ${s.unidade}, frente à faixa de ${fmt(outside[0].p05)} a ${fmt(outside[0].p95)} ${s.unidade}.`
      : `Todos os pontos comparados ficaram na faixa P05–P95, formada com ${i.referencias} soldas anteriores.`;
  $("profile-title").textContent =
    `Perfil de ${s.nome.toLocaleLowerCase("pt-BR")} (${s.unidade})`;
  $("full-weld").href = globalThis.MAVIS_SUPABASE
    ? "#profile"
    : globalThis.MAVIS_STATIC
      ? `?receita=${selected.receita}&solda=${selected.id}#profile`
      : `/soldas/${selected.id}`;
  const mean = i.tendencia_media;
  $("mean-reading").replaceChildren();
  append($("mean-reading"), "b", null, "Média entre soldas comparáveis. ");
  $("mean-reading").append(
    mean
      ? `${changeText(mean, s.unidade, "média")} ${fmt(mean.inicial)} → ${fmt(mean.final)} ${s.unidade}, usando as primeiras e últimas ${mean.por_grupo} médias da sequência de ${mean.soldas} soldas. IC 95% do delta de ${mean.ic95.map(fmt).join(" a ")} ${s.unidade}.`
      : "Amostra insuficiente para comparar as médias da sequência.",
  );
  stats();
  $("sequence-scope").textContent =
    `${s.nome} (${s.unidade}) · ${i.medias_comparaveis.length} soldas anteriores comparáveis, incluindo a selecionada`;
  $("sequence-note").textContent = mean
    ? `${changeText(mean, s.unidade, "média")} Áreas sombreadas destacam os ${mean.por_grupo} registros de cada grupo comparado.`
    : "A linha permite acompanhar a média de cada solda. A comparação estatística requer ao menos 13 soldas elegíveis.";
  $("daily-scope").textContent =
    `${s.nome} · ${s.unidade} · Recorte do histórico`;
  $("comparison-scope").textContent = mean
    ? `${mean.por_grupo} soldas no grupo inicial e ${mean.por_grupo} no final`
    : "Histórico comparável insuficiente para comparar grupos.";
  $("comparison-note").textContent = mean
    ? `${fmt(mean.inicial)} → ${fmt(mean.final)} ${s.unidade}. IC 95% do delta ${mean.ic95.map(fmt).join(" a ")} ${s.unidade}.`
    : "As barras ficam disponíveis quando houver ao menos 13 soldas comparáveis.";
  await Promise.allSettled([
    drawComparisons(
      state.panel,
      s,
      state.catalog.sensores,
      $("trend-period").value,
    ),
    perfil(
      $("profile"),
      i.graficos.solda,
      { ...s, cor: color[s.id] ?? s.cor },
      `${selected.id}-${s.id}`,
      true,
    ),
    loadMap(),
    drawRecipe(state.panel.receita_analise, s.id),
  ]);
}
async function loadMap() {
  if (!document.querySelector(".map-explorer").open) return;
  state.mapRequest?.abort();
  const controller = new AbortController();
  state.mapRequest = controller;
  const rev = ++state.mapRevision,
    s = active(),
    selected = state.panel.selecionada;
  state.map = null;
  $("map-mode").disabled = true;
  $("curve-map").hidden = true;
  message("map-error", "Consultando as curvas comparáveis…");
  try {
    const data = await api(`soldas/${selected.id}/mapa?sensor=${s.id}`, {
      signal: controller.signal,
    });
    if (controller.signal.aborted || rev !== state.mapRevision) return;
    state.map = data;
    await drawMap();
  } catch (e) {
    if (!controller.signal.aborted) message("map-error", e.message);
  } finally {
    if (rev === state.mapRevision) $("map-mode").disabled = false;
  }
}
async function drawMap() {
  if (!state.map) return;
  const s = active(),
    m = state.map;
  let mode = $("map-mode").value;
  for (const opt of $("map-mode").options)
    opt.disabled =
      (opt.value.startsWith("desvios") && !m.relevo) ||
      (!state.can3D && opt.value.endsWith("3d"));
  if (mode.startsWith("desvios") && !m.relevo) mode = state.can3D ? "3d" : "2d";
  if (!state.can3D) mode = mode.replace("3d", "2d");
  $("map-mode").value = mode;
  $("map-scope").textContent =
    m.relevo && mode.startsWith("desvios")
      ? `${m.relevo.curvas.length} soldas · mediana de ${m.relevo.referencias} curvas anteriores à sequência`
      : `${m.curvas.length} soldas · receita e materiais comparáveis`;
  message("map-error");
  $("curve-map").hidden = false;
  try {
    await mapaCurvas($("curve-map"), m, s, mode);
    $("map-note").textContent = mode.startsWith("desvios")
      ? "Azul indica desvio abaixo da mediana; cobre, acima. Arraste para girar e use a roda para ampliar. As medições originais são preservadas."
      : "Medições originais por ponto do ciclo. A faixa de referência dos desvios requer 12 curvas anteriores à sequência.";
  } catch (e) {
    if (mode.endsWith("3d")) {
      state.can3D = false;
      Plotly.purge($("curve-map"));
      await drawMap();
    } else
      message(
        "map-error",
        "Não foi possível renderizar o mapa. Atualize a consulta.",
      );
  }
}
function forecast() {
  const f = state.panel.previsao,
    v = state.panel.validacao,
    box = $("prediction-body");
  box.replaceChildren();
  if (!f)
    append(
      box,
      "p",
      "method",
      "Selecione uma solda com curva para avaliar o cenário.",
    );
  else if (f.estado !== "experimental") {
    append(box, "p", "method", f.mensagem);
  } else {
    const p = append(box, "div", "prob");
    append(p, "strong", null, pct(f.probabilidade));
    append(p, "span", null, "estimativa no horizonte de 8 h");
    append(
      box,
      "p",
      null,
      `${f.aviso ? "Aviso emitido" : "Limiar de aviso não excedido"} pelo escore de curvas (${fmt(f.escore)} frente a ${fmt(f.limiar)}). ${f.soldas} soldas elegíveis formam a janela recente.`,
    );
    append(box, "p", "dates", `${showTime(f.origem)} → ${showTime(f.fim)}`);
    append(
      box,
      "p",
      "method",
      `Na calibração, o mesmo estado reuniu ${f.amostra.casos} janelas com parada entre ${f.amostra.total} janelas. Estimativa suavizada por (casos + 0,5)/(total + 1). IC 95% da frequência observada ${f.amostra.ic95.map(pct).join(" a ")}.`,
    );
    if (f.fora_cobertura)
      append(
        box,
        "p",
        "warn",
        `Os apontamentos de parada disponíveis vão até ${showDate(f.cobertura_paradas)}. A origem selecionada é posterior a essa cobertura.`,
      );
  }
  const dest = $("validation-body");
  dest.replaceChildren();
  if (v?.estado !== "avaliado") {
    append(
      dest,
      "p",
      "method",
      "Histórico insuficiente para testar a regra em um período posterior à calibração.",
    );
    return;
  }
  const model = v.modelos.curvas;
  append(
    dest,
    "p",
    "method",
    `${model.antecipadas.casos} de ${model.antecipadas.total} janelas com parada receberam aviso útil, com ao menos 30 minutos de antecedência. ${v.teste} janelas ficaram reservadas ao teste.`,
  );
  const row = append(dest, "div", "rate-row");
  for (const [title, rate] of [
    ["Com aviso", model.com_aviso],
    ["Sem aviso", model.sem_aviso],
  ]) {
    const b = append(row, "div", "rate");
    append(b, "span", null, title);
    append(b, "strong", null, pct(rate.valor));
    append(
      b,
      "small",
      null,
      `${rate.casos}/${rate.total} janelas · IC 95% ${rate.ic95.map(pct).join(" a ")}`,
    );
  }
  const table = append(dest, "table");
  table.setAttribute("aria-label", "Desempenho da regra por curvas");
  const body = append(table, "tbody");
  body.append(
    tableRow("AUC-ROC", fmt(model.auc_roc), "Brier", fmt(model.brier)),
    tableRow(
      "Avisos sem parada / 100 janelas",
      fmt(model.avisos_sem_registro_por_100),
      "Início do teste",
      showDate(v.inicio_teste),
    ),
  );
  append(
    dest,
    "p",
    "method",
    "Associação por horário com a linha LZG1. O vínculo com o ativo e a avaliação em novos períodos fazem parte da validação operacional.",
  );
}
async function load(weld = "") {
  state.request?.abort();
  state.mapRequest?.abort();
  const controller = new AbortController();
  state.request = controller;
  const revision = ++state.revision;
  message("error");
  message("loading", "Atualizando análises…");
  $("filters").setAttribute("aria-busy", "true");
  try {
    const q = query();
    if (weld) q.set("solda", weld);
    const data = await api(`painel/executivo?${q}`, {
      signal: controller.signal,
    });
    if (controller.signal.aborted || revision !== state.revision) return;
    state.panel = data;
    state.detailsDirty = true;
    $("results").hidden = !data.selecionada;
    if (!data.selecionada) {
      $("weld").replaceChildren();
      $("scope").textContent =
        "Nenhuma solda com curva no recorte selecionado.";
      await liveHistory();
      return;
    }
    $("weld").replaceChildren(
      ...data.opcoes.map(
        (w) => new Option(`#${w.id} · ${showDate(w.datahora)}`, String(w.id)),
      ),
    );
    $("weld").value = String(data.selecionada.id);
    $("scope").textContent =
      `Solda #${data.selecionada.id} · ${showTime(data.selecionada.datahora)} · ${count(data.soldas)} soldas no recorte`;
    drawSensors();
    executiveReading();
    forecast();
    await renderSensor();
    await detailed();
    await liveHistory();
  } catch (e) {
    if (!controller.signal.aborted) {
      $("results").hidden = true;
      message("error", e.message);
      if (e.status === 401) showLogin();
    }
  } finally {
    if (!controller.signal.aborted) {
      message("loading");
      $("filters").setAttribute("aria-busy", "false");
    }
  }
}
async function liveHistory() {
  if (!globalThis.MAVIS_SUPABASE) return;
  const { historyRecords } = await import("./supabase-api.js?v=59c279e44daf");
  const rows = await historyRecords(query());
  let details = $("live-history");
  if (!details) {
    details = element("details", "glass detailed");
    details.id = "live-history";
    document.querySelector(".page-footer").before(details);
  }
  details.replaceChildren();
  append(
    details,
    "summary",
    null,
    `Histórico real do recorte · ${count(rows.length)} soldas`,
  );
  const controls = append(details, "div", "history-controls");
  const label = append(controls, "label", null, "Buscar solda ");
  const input = append(label, "input");
  input.type = "search";
  input.inputMode = "numeric";
  input.placeholder = "Número da solda";
  const previous = append(controls, "button", null, "Anterior");
  previous.type = "button";
  const next = append(controls, "button", null, "Próxima");
  next.type = "button";
  const status = append(controls, "span", "method");
  const table = append(details, "table", "scenario-table"),
    body = append(table, "tbody");
  let page = 0;
  function draw() {
    const filtered = input.value.trim()
      ? rows.filter((r) => String(r.id).includes(input.value.trim()))
      : rows;
    const pages = Math.max(1, Math.ceil(filtered.length / 50));
    page = Math.min(page, pages - 1);
    body.replaceChildren(
      ...filtered.slice(page * 50, page * 50 + 50).map((w) => {
        const link = element("button", "history-weld", `#${w.id}`);
        link.type = "button";
        link.addEventListener("click", () => {
          load(String(w.id));
          $("principal").scrollIntoView({ block: "start" });
        });
        return tableRow(
          link,
          showTime(w.datahora),
          `Material ${w.entrada} / ${w.saida}`,
          `${w.pontos} pontos`,
        );
      }),
    );
    status.textContent = `Página ${page + 1} de ${pages}`;
    previous.disabled = page === 0;
    next.disabled = page >= pages - 1;
  }
  input.addEventListener("input", () => {
    page = 0;
    draw();
  });
  previous.addEventListener("click", () => {
    page--;
    draw();
  });
  next.addEventListener("click", () => {
    page++;
    draw();
  });
  draw();
}
async function detailed() {
  if (!document.querySelector(".detailed").open) return;
  if (!state.panel?.selecionada || !state.detailsDirty) return;
  state.detailsDirty = false;
  $("period-charts").replaceChildren();
  for (const s of state.catalog.sensores) {
    const i = state.panel.indicadores[s.id],
      b = append($("period-charts"), "article", "period-card");
    append(b, "h3", null, `${s.nome} (${s.unidade})`);
    const plot = append(b, "div", "period-plot");
    await painelPeriodos(
      plot,
      i.graficos,
      { ...s, cor: color[s.id] ?? s.cor },
      `${state.panel.selecionada.id}-${s.id}-${state.revision}`,
      innerWidth < 700 ? 2 : 4,
    );
    if (innerWidth < 700) plot.style.height = "280px";
    append(
      b,
      "p",
      null,
      `${changeText(i.global, s.unidade)} ${i.por_solda?.por_solda == null ? "Taxa percentual por solda indisponível ou abaixo da resolução." : `Taxa média de ${pct(i.por_solda.por_solda / 100)} por solda.`} ${statuses[i.triagem.estado]}.`,
    );
    plot.on("plotly_click", (e) => {
      const p = e.points[0];
      if (p?.data.meta === "pico" && p.customdata && !globalThis.MAVIS_STATIC)
        location.href = `/soldas/${p.customdata}`;
    });
  }
}
async function maintenance() {
  try {
    state.maintenance = await api("manutencao");
    const groups = state.maintenance.componentes;
    if (!groups.length) {
      message(
        "maintenance-error",
        "Histórico de paradas indisponível. Importe ou configure o arquivo de apontamentos.",
      );
      return;
    }
    $("component").replaceChildren(
      ...groups.map((g) => new Option(`${g.codigo} · ${g.nome}`, g.codigo)),
    );
    $("ranking").replaceChildren(
      ...groups.map((g) => {
        const row = element("div", "rank");
        append(row, "span", null, `${g.codigo} · ${g.nome}`);
        const track = append(row, "span", "track");
        const bar = append(track, "i");
        bar.style.width = `${(g.episodios / groups[0].episodios) * 100}%`;
        append(row, "b", null, String(g.episodios));
        append(row, "span", null, `${Math.round(g.minutos)} min`);
        return row;
      }),
    );
    const cooling = groups.find((g) => g.codigo === "083");
    if (cooling) $("component").value = cooling.codigo;
    episodes();
  } catch (e) {
    message("maintenance-error", e.message);
  }
}
function episodes() {
  const g = state.maintenance.componentes.find(
      (g) => g.codigo === $("component").value,
    ),
    box = $("episodes");
  box.replaceChildren();
  append(
    box,
    "p",
    "method",
    `${g.episodios} episódios registrados neste componente. Últimos apontamentos disponíveis:`,
  );
  for (const e of g.ultimos) {
    const b = append(box, "div", "episode");
    append(
      b,
      "b",
      null,
      `${showTime(e.inicio)} · ${Math.round((new Date(e.fim) - new Date(e.inicio)) / 60000)} min`,
    );
    for (const note of e.notas) append(b, "p", null, note);
  }
  const notes = g.ultimos.map((e) =>
    e.notas.join(" ").toLocaleLowerCase("pt-BR"),
  );
  if (notes.length === 2 && notes.every((n) => n.includes("chiller")))
    append(
      box,
      "p",
      "next",
      "As duas últimas paradas deste componente citaram o chiller do retificador. Se o sintoma reaparecer, vale conferir seus alarmes e o histórico de refrigeração com a manutenção.",
    );
  else
    append(
      box,
      "p",
      "next",
      "Vale consultar os últimos apontamentos deste componente e confirmar o sintoma com a manutenção antes de definir a correção.",
    );
  append(
    box,
    "p",
    "method",
    "Recorrência por componente, apurada no histórico. A semelhança entre condições dos sensores e esses episódios ainda requer vínculo de ativo confirmado.",
  );
}
let codeRequested = false;
let loginMode = globalThis.MAVIS_SUPABASE?.otpReady ? "code" : "password";
function setupSupabaseLogin(mode = loginMode) {
  if (!globalThis.MAVIS_SUPABASE) return;
  loginMode = mode;
  const codeMode =
    mode === "code" && Boolean(globalThis.MAVIS_SUPABASE.otpReady);
  $("login-methods").hidden = !globalThis.MAVIS_SUPABASE.otpReady;
  $("login-with-password").setAttribute("aria-pressed", String(!codeMode));
  $("login-with-code").setAttribute("aria-pressed", String(codeMode));
  codeRequested = false;
  $("email-label").hidden = false;
  $("login-email").required = true;
  $("login-email").readOnly = false;
  $("password-label").hidden = codeMode;
  $("login-form").elements.senha.required = !codeMode;
  $("login-form").elements.senha.value = "";
  $("otp-label").hidden = true;
  $("login-code").required = false;
  $("login-code").value = "";
  $("reset-login").hidden = true;
  $("login-error").textContent = "";
  $("login-status").textContent = codeMode
    ? "Use o e-mail autorizado. Você receberá um código para entrar."
    : "Use o e-mail e a senha da sua conta do MAVIS.";
  $("login-form").querySelector("button").textContent = codeMode
    ? "Receber código"
    : "Entrar";
}
function showLogin() {
  setupSupabaseLogin();
  $("live-history")?.remove();
  $("workspace").hidden = true;
  $("startup").hidden = true;
  $("login").hidden = false;
  $("base-state").textContent = "Acesso à base";
}
async function start(session) {
  state.catalog = await api("catalogo");
  if (!state.catalog.sensores.length) throw Error("Nenhum sensor habilitado.");
  state.catalog.sensores.sort(
    (a, b) => Number(b.id === "CORRENTE") - Number(a.id === "CORRENTE"),
  );
  if (!active()) state.sensor = state.catalog.sensores[0].id;
  $("recipe").replaceChildren(
    ...state.catalog.receitas.map(
      (r) => new Option(`${r.id} · ${count(r.soldas)} soldas`, String(r.id)),
    ),
  );
  if (globalThis.MAVIS_STATIC) {
    for (const id of ["entry", "exit", "start", "end"])
      $(id).closest("label").hidden = true;
    const history = element("details", "glass detailed");
    history.id = "pages-history";
    append(history, "summary", null, "Histórico dos cenários publicados");
    const table = append(history, "table", "scenario-table");
    const body = append(table, "tbody");
    for (const recipe of state.catalog.receitas) {
      for (const weld of recipe.amostras) {
        const link = element("a", null, `#${weld.id}`);
        link.href = `?receita=${recipe.id}&solda=${weld.id}`;
        body.append(
          tableRow(
            link,
            `Receita ${recipe.id}`,
            showTime(weld.datahora),
            `${weld.pontos} pontos`,
          ),
        );
      }
    }
    document.querySelector(".page-footer").before(history);
    const historyNav = document.querySelector(
      '.masthead nav a[href="/soldas"]',
    );
    if (historyNav) {
      historyNav.href = "#pages-history";
      historyNav.addEventListener("click", () => (history.open = true));
    }
    message(
      "pages-note",
      state.catalog.demonstracao
        ? `DADOS SIMULADOS · Demonstração pública para testar a interface · ${state.catalog.receitas.length} receitas. As análises e os indicadores de previsão desta página foram calculados sobre séries sintéticas.`
        : `Versão de avaliação no GitHub Pages · ${state.catalog.receitas.length} receitas · Análises pré-calculadas da base publicada do MAVIS. A receita e a solda selecionam o cenário analisado. As consultas por materiais e datas estão disponíveis na versão Python.`,
    );
  }
  const url = new URLSearchParams(location.search);
  const requested = url.get("receita");
  const preferred = requested ?? "123";
  if (state.catalog.receitas.some((r) => String(r.id) === preferred))
    $("recipe").value = preferred;
  materialOptions();
  if (globalThis.MAVIS_SUPABASE) {
    message(
      "pages-note",
      "BASE OPERACIONAL · Selecione receita, materiais e período para analisar os sensores.",
    );
    const historyNav = document.querySelector(
      '.masthead nav a[href="/soldas"]',
    );
    if (historyNav) {
      historyNav.href = "#live-history";
      historyNav.addEventListener("click", () => {
        const section = $("live-history");
        if (section) section.open = true;
      });
    }
  }
  if (state.catalog.demonstracao) {
    document.querySelector(".line-badge").textContent = "DADOS SIMULADOS";
    document.querySelector(".prediction .badge").textContent = "Simulação";
    document.querySelector(".validation h3").textContent =
      "Desempenho na base simulada";
  }
  $("startup").hidden = true;
  $("workspace").hidden = false;
  $("login").hidden = true;
  $("logout").hidden = !session.senha_configurada;
  $("base-state").textContent =
    `${state.catalog.demonstracao ? "Demonstração · " : globalThis.MAVIS_STATIC ? "Avaliação · " : ""}Base até ${showDate(state.catalog.fim)}`;
  await Promise.allSettled([load(url.get("solda") ?? ""), maintenance()]);
}
$("filters").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (globalThis.MAVIS_SUPABASE) {
    const { refreshData } = await import("./supabase-api.js?v=59c279e44daf");
    refreshData();
  }
  load();
});
$("recipe").addEventListener("change", () => {
  materialOptions();
  load();
});
for (const id of ["entry", "exit", "start", "end"])
  $(id).addEventListener("change", () => {
    if ($("filters").reportValidity()) load();
  });
$("weld").addEventListener("change", () => load($("weld").value));
$("map-mode").addEventListener("change", drawMap);
$("reset-map").addEventListener("click", () => {
  $("curve-map").layout &&
    Plotly.relayout($("curve-map"), {
      "scene.camera": {
        eye: { x: 1.05, y: -1.3, z: 0.9 },
        projection: { type: "perspective" },
      },
    });
});
$("component").addEventListener("change", episodes);
document.querySelector(".detailed").addEventListener("toggle", detailed);
document.querySelector(".map-explorer").addEventListener("toggle", () => {
  if (state.panel?.selecionada) loadMap();
});
$("trend-period").addEventListener("change", () => {
  if (state.panel?.selecionada)
    drawOscillation(
      state.panel.indicadores[state.sensor],
      active(),
      $("trend-period").value,
    );
});
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.target.querySelector("button");
  button.disabled = true;
  try {
    if (globalThis.MAVIS_SUPABASE) {
      const { requestCode, verifyCode, signInPassword } = await import(
        "./supabase-api.js?v=59c279e44daf"
      );
      const email = e.target.elements.email.value.trim();
      $("login-error").textContent = "";
      if (loginMode === "password") {
        await signInPassword(email, e.target.elements.senha.value);
        e.target.reset();
        await start({ senha_configurada: true });
        return;
      }
      if (!codeRequested) {
        await requestCode(email);
        codeRequested = true;
        $("login-email").readOnly = true;
        $("otp-label").hidden = false;
        $("login-code").required = true;
        $("reset-login").hidden = false;
        $("login-status").textContent =
          "Código solicitado. Confira seu e-mail e a pasta de spam e digite os números recebidos.";
        button.textContent = "Entrar";
        $("login-code").focus();
      } else {
        await verifyCode(email, e.target.elements.code.value.trim());
        e.target.reset();
        await start({ senha_configurada: true });
      }
      return;
    }
    await api("sessao", {
      method: "POST",
      body: JSON.stringify({ senha: e.target.elements.senha.value }),
    });
    e.target.reset();
    await start({ senha_configurada: true });
  } catch (err) {
    $("login-error").textContent = err.message;
  } finally {
    button.disabled = false;
  }
});
$("logout").addEventListener("click", async () => {
  await api("sessao", { method: "DELETE" });
  state.request?.abort();
  state.mapRequest?.abort();
  showLogin();
});
$("reset-login").addEventListener("click", () => setupSupabaseLogin());
$("login-with-password").addEventListener("click", () =>
  setupSupabaseLogin("password"),
);
$("login-with-code").addEventListener("click", () =>
  setupSupabaseLogin("code"),
);
globalThis.addEventListener("mavis-auth-changed", () => {
  state.request?.abort();
  state.mapRequest?.abort();
  state.panel = null;
  state.map = null;
  state.maintenance = null;
  showLogin();
});
setupSupabaseLogin();
try {
  const s = await api("sessao");
  if (s.autorizado) await start(s);
  else showLogin();
} catch (e) {
  if (globalThis.MAVIS_SUPABASE && e.status === 403) {
    showLogin();
    $("login-error").textContent = e.message;
  } else $("startup").textContent = e.message;
}
