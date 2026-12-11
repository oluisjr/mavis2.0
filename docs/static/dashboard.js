import {
  $,
  api,
  element,
  fmt,
  count,
  showDate,
  showTime,
  tableRow,
} from "./ui.js?v=bd26b8a2a8ce";
import { mapaCurvas, perfil, painelPeriodos } from "./charts.js?v=bd26b8a2a8ce";
import { drawComparisons, drawOscillation } from "./comparisons.js?v=bd26b8a2a8ce";
import { drawRecipe } from "./recipe-panel.js?v=bd26b8a2a8ce";
import {
  equipmentHealth,
  simpleChange,
  toneForScore,
} from "./operator-insights.js?v=bd26b8a2a8ce";

const percent = new Intl.NumberFormat("pt-BR", {
  style: "percent",
  maximumFractionDigits: 2,
});
const pct = (v) => (v == null ? "—" : percent.format(v));
let manager;
let managerNavigation;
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
  health: null,
};
const color = {
  CORRENTE: "#17866d",
  PRESSAO_SOLDA: "#ba7843",
  VELOCIDADE: "#477fa1",
  PRESSAO_MARTELADOR: "#8b7aa7",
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
function technical(parent, title, text) {
  const details = append(parent, "details", "technical-details");
  append(details, "summary", null, title);
  if (text) append(details, "p", null, text);
  return details;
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
      const condition = state.health.components.find((c) => c.sensor === s.id);
      b.dataset.tone = condition.tone;
      b.style.setProperty("--condition", condition.color);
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
      const health = append(b, "div", "sensor-health");
      append(health, "span", null, condition.name);
      append(
        health,
        "b",
        null,
        condition.score == null ? "Sem avaliação" : `${condition.score}/100`,
      );
      const track = append(b, "div", "health-track");
      const meter = append(track, "span");
      meter.style.width = `${condition.score ?? 0}%`;
      append(b, "p", "status condition-label", condition.label);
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
  return simpleChange(change, unit, type);
}
function executiveReading() {
  const health = state.health;
  const card = $("equipment-health");
  card.dataset.tone = health.tone;
  card.style.setProperty("--condition", health.color);
  document.querySelector(".line-badge i").style.background = health.color;
  $("equipment-score").textContent =
    health.score == null ? "—" : String(health.score);
  $("equipment-status").textContent = health.label;
  $("equipment-meter").style.width = `${health.score ?? 0}%`;
  $("equipment-coverage").textContent =
    `${health.partial ? "Avaliação parcial · " : "Sinais desta solda · "}${health.available} de ${health.total} sensores avaliados`;
  const reading = $("executive-reading");
  reading.dataset.tone = health.tone;
  reading.style.setProperty("--condition", health.color);
  const candidates = state.catalog.sensores
    .map((sensor) => ({
      sensor,
      change: state.panel.indicadores[sensor.id].tendencia_media,
    }))
    .filter((x) => x.change?.percentual != null)
    .sort((a, b) => {
      const confirmed = (x) =>
        x.change.ic95 && (x.change.ic95[0] > 0 || x.change.ic95[1] < 0) ? 1 : 0;
      return (
        confirmed(b) - confirmed(a) ||
        Math.abs(b.change.percentual) - Math.abs(a.change.percentual)
      );
    });
  const leading = candidates[0],
    worst = health.worst;
  if (worst && worst.score < 85) {
    $("executive-summary").textContent = `${worst.name}: ${worst.reason}`;
    $("executive-attention").textContent = worst.action;
  } else if (leading) {
    $("executive-summary").textContent =
      `${leading.sensor.nome}: ${simpleChange(leading.change, leading.sensor.unidade)} Comparação das últimas ${leading.change.por_grupo} soldas com o grupo inicial.`;
    $("executive-attention").textContent =
      health.score == null
        ? "Ainda faltam referências para avaliar toda a máquina."
        : "Sem desvio forte nos sinais desta solda. Continue acompanhando as próximas.";
  } else {
    $("executive-summary").textContent =
      health.score == null
        ? "Ainda estamos reunindo soldas para avaliar a máquina."
        : "Os sinais desta solda estão próximos do padrão habitual.";
    $("executive-attention").textContent =
      health.score == null
        ? "As leituras medidas continuam disponíveis abaixo."
        : "Continue acompanhando as próximas soldas.";
  }
  $("executive-evidence").textContent = leading
    ? `${leading.sensor.nome}: ${fmt(leading.change.inicial)} → ${fmt(leading.change.final)} ${leading.sensor.unidade}. IC95% da diferença: ${leading.change.ic95.map(fmt).join(" a ")} ${leading.sensor.unidade}; ${leading.change.por_grupo} soldas em cada grupo.`
    : "A comparação das médias ainda não tem histórico suficiente.";
}
function stats() {
  const s = active(),
    i = state.panel.indicadores[s.id];
  $("statistics-scope").textContent = `${s.nome} · ${s.unidade}`;
  $("stats").replaceChildren();
  const global = append($("stats"), "article", "glass stat");
  append(global, "span", "eyebrow", "NO PERÍODO SELECIONADO");
  append(global, "h3", null, simpleChange(i.global, s.unidade, "oscilação"));
  if (i.global)
    technical(
      global,
      "Ver números da comparação",
      `${fmt(i.global.inicial)} → ${fmt(i.global.final)} ${s.unidade}. Primeiros e últimos ${i.global.intervalos} dias válidos. P90 diário da oscilação local P99. IC95% da diferença: ${i.global.ic_delta ? i.global.ic_delta.map(fmt).join(" a ") : "indisponível"} ${s.unidade}.`,
    );
  const recent = append($("stats"), "article", "glass stat"),
    c = i.por_solda;
  append(recent, "span", "eyebrow", "ENTRE SOLDAS PARECIDAS");
  append(recent, "h3", null, simpleChange(c, s.unidade, "oscilação"));
  if (c) {
    const rate =
      c.por_solda == null
        ? `${fmt(c.delta_por_solda)} ${s.unidade}`
        : `${c.por_solda > 0 ? "+" : ""}${pct(c.por_solda / 100)}`;
    append(recent, "p", null, `Variação média de ${rate} por solda.`);
    technical(
      recent,
      "Ver números da comparação",
      `Até 30 soldas anteriores e a selecionada, com mesma receita, materiais e MeasP. IC95% da diferença: ${c.ic_delta?.map(fmt).join(" a ") ?? "indisponível"} ${s.unidade}.`,
    );
  }
  const distribution = append($("stats"), "article", "glass stat");
  append(distribution, "span", "eyebrow", "DENTRO DESTA SOLDA");
  append(
    distribution,
    "h3",
    null,
    `Valor central: ${fmt(i.estatisticas.mediana)} ${s.unidade}`,
  );
  append(
    distribution,
    "p",
    null,
    `${count(state.panel.selecionada.pontos)} leituras · variação típica de ${fmt(i.estatisticas.desvio_padrao)} ${s.unidade}.`,
  );
  const details = technical(distribution, "Ver distribuição completa");
  const dl = append(details, "dl");
  for (const [label, key] of [
    ["Mediana", "mediana"],
    ["Desvio padrão", "desvio_padrao"],
    ["P05", "p05"],
    ["P95", "p95"],
  ]) {
    const item = append(dl, "div");
    append(item, "dt", null, label);
    append(item, "dd", null, fmt(i.estatisticas[key]));
  }
  append(
    details,
    "p",
    null,
    `Pico local: ${fmt(i.triagem.pico)} ${s.unidade}. Referência do pico: ${fmt(i.triagem.limite_pico)} ${s.unidade}.`,
  );
}
async function renderSensor() {
  const s = active(),
    i = state.panel.indicadores[s.id],
    selected = state.panel.selecionada;
  $("active-sensor").textContent = `${s.nome} (${s.unidade})`;
  const health = state.health.components.find((c) => c.sensor === s.id);
  const box = $("finding-title").closest("article");
  box.dataset.tone = health.tone;
  box.style.setProperty("--condition", health.color);
  $("finding-title").textContent = health.label;
  $("finding").textContent = i.comparaveis
    ? `${count(i.fora)} de ${count(i.comparaveis)} leituras saíram do padrão habitual. ${health.action}`
    : "Ainda faltam soldas parecidas para formar uma referência.";
  $("profile-title").textContent =
    `Leitura de ${s.nome.toLocaleLowerCase("pt-BR")} (${s.unidade})`;
  $("full-weld").href = globalThis.MAVIS_SUPABASE
    ? "#profile"
    : globalThis.MAVIS_STATIC
      ? `?receita=${selected.receita}&solda=${selected.id}#profile`
      : `/soldas/${selected.id}`;
  const mean = i.tendencia_media;
  $("mean-reading").textContent = simpleChange(mean, s.unidade);
  stats();
  $("sequence-scope").textContent =
    `${s.nome} · ${i.medias_comparaveis.length} soldas parecidas · ${s.unidade}`;
  $("sequence-note").replaceChildren();
  $("sequence-note").append(
    document.createTextNode(simpleChange(mean, s.unidade)),
  );
  if (mean)
    technical(
      $("sequence-note"),
      "Ver comparação completa",
      `${fmt(mean.inicial)} → ${fmt(mean.final)} ${s.unidade}; ${mean.por_grupo} soldas por grupo. IC95% da diferença: ${mean.ic95.map(fmt).join(" a ")} ${s.unidade}. Grupos sombreados no gráfico.`,
    );
  $("daily-scope").textContent = `${s.nome} · ${s.unidade}`;
  $("comparison-scope").textContent = mean
    ? `${mean.por_grupo} soldas antes e ${mean.por_grupo} agora`
    : "Ainda faltam soldas para comparar.";
  $("comparison-note").textContent = mean
    ? `${fmt(mean.inicial)} → ${fmt(mean.final)} ${s.unidade}.`
    : "";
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
  const card = box.closest("article");
  card.dataset.tone =
    !f || f.estado !== "experimental" || f.fora_cobertura
      ? "unknown"
      : f.aviso
        ? "warning"
        : "watch";
  card.style.setProperty(
    "--condition",
    toneForScore(card.dataset.tone === "warning" ? 50 : null).color,
  );
  if (!f || f.estado !== "experimental") {
    append(
      box,
      "p",
      null,
      "Ainda não há histórico suficiente para estimar uma parada nesta solda.",
    );
    if (f?.mensagem) technical(box, "Ver situação do histórico", f.mensagem);
  } else {
    const p = append(box, "div", "prob");
    append(p, "strong", null, pct(f.probabilidade));
    append(p, "span", null, "estimativa histórica para 8 horas");
    append(
      box,
      "p",
      null,
      f.fora_cobertura
        ? "O histórico de paradas precisa ser atualizado para avaliar esta solda."
        : f.aviso
          ? "Os sinais pedem atenção. Confira os componentes indicados acima."
          : "O aviso da previsão não foi acionado. Continue acompanhando os sensores.",
    );
    append(box, "p", "dates", `${showTime(f.origem)} → ${showTime(f.fim)}`);
    const details = technical(
      box,
      "Ver os dados da previsão",
      `Base: ${f.soldas} soldas nas oito horas anteriores. Escore ${fmt(f.escore)}, limite de aviso ${fmt(f.limiar)}. Na calibração, houve parada em ${f.amostra.casos} de ${f.amostra.total} períodos parecidos. IC95% da frequência: ${f.amostra.ic95.map(pct).join(" a ")}. Estimativa suavizada: (casos + 0,5)/(total + 1).`,
    );
    if (f.fora_cobertura)
      append(
        details,
        "p",
        null,
        `Registros de paradas disponíveis até ${showDate(f.cobertura_paradas)}; a solda selecionada é posterior a essa data.`,
      );
  }
  const dest = $("validation-body");
  dest.replaceChildren();
  if (v?.estado !== "avaliado") {
    append(
      dest,
      "p",
      null,
      "Ainda faltam registros para conferir se os avisos antecipam paradas.",
    );
    return;
  }
  const model = v.modelos.curvas;
  append(
    dest,
    "p",
    "validation-headline",
    `${model.antecipadas.casos} de ${model.antecipadas.total} períodos com parada tiveram aviso antecipado.`,
  );
  append(
    dest,
    "p",
    "method",
    model.antecipadas.casos < model.antecipadas.total
      ? "A previsão ainda precisa melhorar. Use os sinais dos sensores para orientar a verificação."
      : "Resultado observado no teste. Continue conferindo os avisos com a manutenção.",
  );
  const row = append(dest, "div", "rate-row");
  for (const [title, rate] of [
    ["Paradas após um aviso", model.com_aviso],
    ["Paradas sem aviso", model.sem_aviso],
  ]) {
    const b = append(row, "div", "rate");
    append(b, "span", null, title);
    append(b, "strong", null, pct(rate.valor));
    append(b, "small", null, `${rate.casos} de ${rate.total} períodos`);
  }
  const details = technical(
    dest,
    "Ver avaliação completa",
    `Aviso antecipado: ao menos 30 minutos antes. ${v.teste} períodos reservados para teste. IC95% com aviso: ${model.com_aviso.ic95.map(pct).join(" a ")}; sem aviso: ${model.sem_aviso.ic95.map(pct).join(" a ")}.`,
  );
  const table = append(details, "table"),
    body = append(table, "tbody");
  table.setAttribute("aria-label", "Desempenho da regra por curvas");
  body.append(
    tableRow("AUC-ROC", fmt(model.auc_roc), "Brier", fmt(model.brier)),
    tableRow(
      "Avisos sem parada / 100 períodos",
      fmt(model.avisos_sem_registro_por_100),
      "Início do teste",
      showDate(v.inicio_teste),
    ),
  );
  append(
    details,
    "p",
    null,
    "Associação por horário com a linha LZG1. O vínculo com o ativo e novos períodos ainda precisam de validação operacional. A estimativa não determina o tempo até uma falha.",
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
    state.health = equipmentHealth(data, state.catalog.sensores);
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
  const { historyRecords } = await import("./supabase-api.js?v=bd26b8a2a8ce");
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
      `${changeText(i.global, s.unidade)} ${i.por_solda?.por_solda == null ? "Ainda não foi possível calcular a variação por solda." : `Taxa média de ${pct(i.por_solda.por_solda / 100)} por solda.`} ${state.health.components.find((c) => c.sensor === s.id).label}.`,
    );
    plot.on("plotly_click", (e) => {
      const p = e.points[0];
      if (p?.data.meta === "pico" && p.customdata && !globalThis.MAVIS_STATIC) {
        if (globalThis.MAVIS_SUPABASE) {
          load(String(p.customdata));
          $("principal").scrollIntoView({ block: "start" });
        } else location.href = `/soldas/${p.customdata}`;
      }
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
    `${g.episodios} paradas registradas · últimas ocorrências`,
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
      "As duas últimas paradas citaram o chiller do retificador. Se o problema voltar, confira os alarmes do chiller com a manutenção.",
    );
  else
    append(
      box,
      "p",
      "next",
      "Confira estes registros com a manutenção antes de decidir a correção.",
    );
  technical(
    box,
    "Ver origem desta orientação",
    "Registros anteriores deste componente. A semelhança com os sinais atuais e o vínculo entre sensor e ativo ainda precisam ser confirmados.",
  );
}
function setupTokenLogin() {
  $("login-password").type = "password";
  $("toggle-password").setAttribute("aria-label", "Mostrar token");
  $("toggle-password").setAttribute("aria-pressed", "false");
  $("login-form").reset();
  $("login-error").textContent = "";
  $("login-status").textContent = "";
  $("login-submit").textContent = "Entrar no painel →";
}
function showLogin() {
  manager?.dispose();
  manager = null;
  managerNavigation?.abort();
  $("legacy-dashboard").hidden = false;
  $("manager-legacy-return")?.remove();
  const nav = document.querySelector(".masthead nav");
  if (nav.dataset.original) {
    nav.innerHTML = nav.dataset.original;
    delete nav.dataset.original;
  }
  $("logout").hidden = true;
  setupTokenLogin();
  document.body.classList.add("is-locked");
  $("live-history")?.remove();
  $("access-panel")?.remove();
  $("access-identity")?.remove();
  $("workspace").hidden = true;
  $("startup").hidden = true;
  $("login").hidden = false;
  $("base-state").textContent = "Acesso à base";
}
async function startManager(session) {
  manager?.dispose();
  managerNavigation?.abort();
  managerNavigation = new AbortController();
  const signal = managerNavigation.signal;
  const nav = document.querySelector(".masthead nav");
  nav.dataset.original ??= nav.innerHTML;
  nav.replaceChildren(...[
    ["Visão geral", "manager-panel"], ["Histórico", "mg-history"],
    ["Análises", "mg-analysis"], ["Paradas", "mg-maintenance"], ["Acessos", "access-panel"],
  ].map(([name, id], index) => {
    const link = element("a", index === 0 ? "active" : null, name);
    link.href = "#" + id;
    link.addEventListener("click", event => {
      event.preventDefault();
      $("legacy-dashboard").hidden = true;
      $("manager-panel").hidden = false;
      const target = $(id);
      if (target instanceof HTMLDetailsElement) target.open = true;
      target?.scrollIntoView({block:"start"});
      for (const sibling of nav.children) sibling.classList.toggle("active", sibling === link);
    }, {signal});
    return link;
  }));
  $("workspace").hidden = false;
  $("startup").hidden = true;
  $("login").hidden = true;
  $("logout").hidden = false;
  document.body.classList.remove("is-locked");
  $("base-state").textContent = `Base até ${showDate(state.catalog.fim)} · Modo histórico`;
  $("recipe").replaceChildren(...state.catalog.receitas.map(r => new Option(String(r.id), String(r.id))));
  const footer = document.querySelector("#workspace .page-footer");
  const { mountAccessPanel } = await import("./access-panel.js?v=bd26b8a2a8ce");
  mountAccessPanel(session.identity);
  if ($("access-panel")) $("workspace").append($("access-panel"));
  if ($("access-identity")) footer.before($("access-identity"));
  if (signal.aborted) return;
  const {mountManager} = await import("./manager.js?v=bd26b8a2a8ce");
  if (signal.aborted) return;
  manager = mountManager(state.catalog, session, {async openRecord(weld, sensor, entry, exit) {
    $("legacy-dashboard").hidden = false;
    $("manager-panel").hidden = true;
    if (!$("manager-legacy-return")) {
      const button = element("button", "primary", "← Voltar à visão da operação");
      button.id = "manager-legacy-return";
      button.type = "button";
      button.addEventListener("click", () => nav.firstElementChild.click(), {signal});
      $("legacy-dashboard").prepend(button);
    }
    $("recipe").value = weld.receita;
    materialOptions();
    $("entry").value = entry;
    $("exit").value = exit;
    $("start").value = "";
    $("end").value = "";
    state.sensor = sensor;
    $("legacy-dashboard").scrollIntoView({block:"start"});
    await Promise.allSettled([load(String(weld.id)), maintenance()]);
  }});
  await manager.ready;
}
async function start(session) {
  state.catalog = await api("catalogo");
  if (!state.catalog.sensores.length) throw Error("Nenhum sensor habilitado.");
  state.catalog.sensores.sort(
    (a, b) => Number(b.id === "CORRENTE") - Number(a.id === "CORRENTE"),
  );
  if (globalThis.MAVIS_SUPABASE) return startManager(session);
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
  if (state.catalog.demonstracao) {
    document.querySelector(".line-badge").textContent = "DADOS SIMULADOS";
    document.querySelector(".prediction .badge").textContent = "Simulação";
    document.querySelector(".validation h3").textContent =
      "Desempenho na base simulada";
  }
  $("startup").hidden = true;
  document.body.classList.remove("is-locked");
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
    const { refreshData } = await import("./supabase-api.js?v=bd26b8a2a8ce");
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
  const button = $("login-submit");
  button.disabled = true;
  const buttonLabel = button.textContent;
  button.textContent = "Aguarde…";
  try {
    if (globalThis.MAVIS_SUPABASE) {
      const { signInToken } = await import("./supabase-api.js?v=bd26b8a2a8ce");
      $("login-error").textContent = "";
      const session = await signInToken(e.target.elements.token.value);
      e.target.reset();
      await start({ senha_configurada: true, identity: session.identity });
      return;
    }
    await api("sessao", {
      method: "POST",
      body: JSON.stringify({ senha: e.target.elements.token.value }),
    });
    e.target.reset();
    await start({ senha_configurada: true });
  } catch (err) {
    $("login-error").textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = buttonLabel;
  }
});
$("logout").addEventListener("click", async () => {
  try { await api("sessao", { method: "DELETE" }); }
  catch (error) {
    if (error.status !== 401) {
      message("pages-note", "Não foi possível confirmar a saída. Verifique a conexão e clique em Sair novamente.");
      return;
    }
  }
  state.request?.abort();
  state.mapRequest?.abort();
  showLogin();
});
$("toggle-password").addEventListener("click", () => {
  const input = $("login-password"),
    visible = input.type === "password";
  input.type = visible ? "text" : "password";
  $("toggle-password").setAttribute(
    "aria-label",
    visible ? "Ocultar token" : "Mostrar token",
  );
  $("toggle-password").setAttribute("aria-pressed", String(visible));
});
globalThis.addEventListener("mavis-auth-changed", () => {
  state.request?.abort();
  state.mapRequest?.abort();
  state.panel = null;
  state.map = null;
  state.maintenance = null;
  state.health = null;
  showLogin();
});
setupTokenLogin();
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
