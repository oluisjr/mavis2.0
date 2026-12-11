import { $, element, tableRow, fmt, count, showTime, showDate, leitura, api } from "./ui.js?v=655cb6b60bc3";
import { accessRequest, recipeRows, refreshData } from "./supabase-api.js?v=655cb6b60bc3";
import { recipePattern } from "./supabase-analytics.js?v=655cb6b60bc3";
import { mapaCurvas, perfil } from "./charts.js?v=655cb6b60bc3";
import { equipmentHealth, simpleChange } from "./operator-insights.js?v=655cb6b60bc3";
import { byMaterial, dateShift, dayOf, historicalSignals, periodSummary, periodStops, sensorColors, trendReadings } from "./manager-analytics.js?v=655cb6b60bc3";
import { drawHistory, drawRelief } from "./manager-history.js?v=655cb6b60bc3";

const colorDot = sensor => {
  const dot = element("i", "manager-dot");
  dot.style.background = sensor.cor;
  return dot;
};
const write = (id, value) => { $(id).textContent = value; };
const duration = minutes => {
  const n = Math.round(minutes);
  return n >= 60 ? `${Math.floor(n / 60)} h ${String(n % 60).padStart(2, "0")} min` : `${n} min`;
};
const sign = x => x > 0 ? "+" : "";
const switchOn = (item, set, value) => item.querySelectorAll("[data-" + set + "]").forEach(button =>
  button.setAttribute("aria-pressed", button.dataset[set] === value ? "true" : "false"),
);
function note(id, text = "") {
  write(id, text);
  $(id).hidden = !text;
}
function textLines(node, lines) {
  node.replaceChildren(...lines.map(text => element("p", null, text)));
}
function bars(values, makeRow) {
  const tbody = element("tbody");
  tbody.append(...values.map(makeRow));
  const table = element("table");
  table.append(tbody);
  return table;
}
function bar(percent, color, diverging = false) {
  const wrap = element("span", `manager-meter-bar${diverging ? " diverging" : ""}`);
  wrap.setAttribute("aria-hidden", "true");
  const fill = element("i");
  const width = Math.min(diverging ? 50 : 100, Math.abs(percent));
  fill.style.width = width + "%";
  if (color) fill.style.background = color;
  if (diverging) fill.style.left = (percent < 0 ? 50 - width : 50) + "%";
  wrap.append(fill);
  return wrap;
}
function compactControls(select, values, label) {
  const saved = select.value;
  select.replaceChildren(new Option(label, ""), ...values.map(value => new Option(String(value), String(value))));
  if (values.includes(Number(saved)) && saved !== "") select.value = saved;
}
function longestDeviation(curve) {
  let best = [], current = [], previous = 0;
  for (const p of curve) {
    const direction = p.valor == null || p.p05 == null || p.p95 == null ? 0 : p.valor < p.p05 ? -1 : p.valor > p.p95 ? 1 : 0;
    if (!direction || direction !== previous) current = [];
    if (direction) current.push({p, direction});
    if (current.length > best.length) best = [...current];
    previous = direction;
  }
  return best;
}
function recurringDeviation(relief, run, resolution) {
  if (!relief || run.length < 3 || relief.curvas.length < 3) return "";
  const positions = new Map(relief.pontos.map((point, index) => [point, index]));
  const chosen = relief.curvas.at(-1);
  const interval = run.map(({p}) => positions.get(p.ponto)).filter(index =>
    Number.isFinite(chosen.desvios[index]) && Math.abs(chosen.desvios[index]) >= resolution,
  );
  if (interval.length < 3) return "";
  const previous = relief.curvas.slice(0, -1).filter(row =>
    interval.filter(index => Number.isFinite(row.desvios[index])).length >= Math.ceil(interval.length * .8),
  );
  if (previous.length < 2) return "";
  const recurring = previous.filter(row => interval.filter(index => {
    const observed = row.desvios[index], target = chosen.desvios[index];
    return Math.sign(observed) === Math.sign(target) &&
      Math.abs(observed) >= Math.max(resolution, Math.abs(target) * .5);
  }).length >= Math.ceil(interval.length * .7)).length;
  return recurring >= 2 ? `Um desvio parecido apareceu no mesmo trecho em ${recurring} de ${previous.length} curvas anteriores.` : "";
}
function coverageText(history) {
  const periods = history?.periodos ?? [];
  return periods.length ? periods.map(p => `${showDate(p.inicio)} a ${showDate(p.fim)}`).join(" · ") : "";
}

export function mountManager(catalog, session, {openRecord}) {
  const root = $("manager-panel");
  const sensors = catalog.sensores.map(s => ({...s, cor:sensorColors[s.id] ?? s.cor}));
  const params = new URLSearchParams(location.search);
  const accessible = session.identity?.permission === "admin";
  const recipes = catalog.receitas;
  const initial = recipes.find(recipe => recipe.id === Number(params.get("receita"))) ??
    [...recipes].sort((a,b) => b.fim.localeCompare(a.fim) || b.soldas - a.soldas)[0];
  let recipe = initial, rows = [], points = [], dayRows = [], panel = null, map = null, health = null, trends = {};
  let stopData = {}, saved = [], checksReady = false, actions = [], sensorId = sensors[0].id, requestedWeld = null;
  let focus = initial.fim, rangeMode = "all", mode = "day", mapMode = "3d", customRange = null;
  let disposed = false, revision = 0, mapRevision = 0, request, mapRequest, expanded = false;
  let comparisonIds = [], comparisonPanels = [], comparisonRevision = 0, comparisonRequest;
  let exploreStart = focus, exploreEnd = focus;
  const handlers = new AbortController();
  const listen = (node, event, fn) => node.addEventListener(event, fn, {signal:handlers.signal});
  const isCurrent = n => !disposed && n === revision;
  const selectedSensor = () => sensors.find(s => s.id === sensorId);
  const activeStops = () => stopData.historico?.episodios ?? [];
  const matches = () => byMaterial(rows, $("mg-in").value, $("mg-out").value);

  function dialog(title) {
    write("mg-dialog-title", title);
    const body = $("mg-dialog-body");
    body.replaceChildren();
    if (!$("mg-dialog").open) $("mg-dialog").showModal();
    return body;
  }
  function errors(error) {
    if (!disposed && error.name !== "AbortError") note("mg-status", error.message || "Não foi possível carregar a consulta.");
  }
  const currentURL = () => {
    const url = new URL(location.href);
    url.searchParams.set("receita", recipe.id);
    url.searchParams.set("dia", focus);
    if (panel?.selecionada) url.searchParams.set("solda", panel.selecionada.id);
    else url.searchParams.delete("solda");
    history.replaceState(null, "", url);
  };
  function select(day, weld, sensor) {
    if (day) {
      const view = range();
      if ((rangeMode === "custom" || rangeMode === "all") && (day < view[0] || day >= view[1])) {
        note("mg-status", "A data está fora do período selecionado. Ajuste o período para selecioná-la."); return;
      }
      focus = day;
    }
    if (sensor) sensorId = sensor;
    update(weld).catch(errors);
  }
  function showSelectedButtons() {
    switchOn(root, "range", rangeMode);
    switchOn(root, "view", mode);
    switchOn(root, "map", mapMode);
    $("mg-sensor").value = sensorId;
  }
  function range() {
    const first = points[0] ? dayOf(points[0].row) : recipe.inicio;
    const last = points.at(-1) ? dayOf(points.at(-1).row) : recipe.fim;
    if (rangeMode === "custom") return [customRange[0], dateShift(customRange[1], 1)];
    if (rangeMode === "all") return [first, dateShift(last, 1)];
    return [dateShift(focus, 1 - Number(rangeMode)), dateShift(focus, 1)];
  }
  function updateHistory() {
    const view = range();
    write("mg-history-scope", `Receita ${recipe.id} · ${count(periodSummary(points, view[0], view[1]).total)} soldas no período`);
    write("mg-history-context", `${showDate(focus)} · ${selectedSensor().nome} · ${showDate(view[0])} a ${showDate(dateShift(view[1], -1))}`);
    for (const id of ["mg-sensor-keys", "mg-sensor-values"]) $(id).style.gridTemplateRows = `repeat(${sensors.length}, minmax(0, 1fr))`;
    $("mg-sensor-keys").replaceChildren(...sensors.map(sensor => {
      const button = element("button");
      button.type = "button";
      button.dataset.sensor = sensor.id;
      button.setAttribute("aria-pressed", String(sensor.id === sensorId));
      button.append(colorDot(sensor), document.createTextNode(sensor.nome), element("small", null, sensor.unidade));
      return button;
    }));
    $("mg-sensor-values").replaceChildren(...sensors.map(sensor => {
      const item = panel?.indicadores?.[sensor.id];
      const condition = health?.components.find(c => c.sensor === sensor.id);
      const node = element("div");
      const status = element("span", "manager-status", condition?.label ?? "Sem avaliação");
      status.dataset.tone = condition?.tone ?? "unknown";
      const mean = element("strong", null, leitura(item?.media, sensor.unidade));
      mean.title = `Média de ${sensor.nome} na solda ${panel?.selecionada?.id ?? "em foco"}`;
      node.append(mean, document.createElement("br"), status);
      return node;
    }));
    syncRangeControls(view);
    return drawHistory($("mg-history-plot"), points, sensors, focus, view, mode, activeStops(), select);
  }
  function syncRangeControls(view) {
    const first = points[0] ? dayOf(points[0].row) : recipe.inicio;
    const last = points.at(-1) ? dayOf(points.at(-1).row) : recipe.fim;
    const offset = day => Math.round((Date.parse(day + "T00:00:00Z") - Date.parse(first + "T00:00:00Z")) / 86400000);
    const max = Math.max(0, offset(last));
    for (const id of ["mg-range-start", "mg-range-end"]) { $(id).max = max; $(id).disabled = !max; }
    $("mg-range-start").value = Math.max(0, Math.min(max, offset(view[0])));
    $("mg-range-end").value = Math.max(0, Math.min(max, offset(dateShift(view[1], -1))));
    updateRangeLabel();
    if (view[0] < first || dateShift(view[1], -1) > last)
      write("mg-range-label", `${showDate(view[0])} a ${showDate(dateShift(view[1], -1))} · controle limitado à base`);
  }
  function updateRangeLabel() {
    const first = points[0] ? dayOf(points[0].row) : recipe.inicio;
    const start = dateShift(first, Number($("mg-range-start").value));
    const end = dateShift(first, Number($("mg-range-end").value));
    write("mg-range-label", `${showDate(start)} a ${showDate(end)}`);
    $("mg-range-start").setAttribute("aria-valuetext", showDate(start));
    $("mg-range-end").setAttribute("aria-valuetext", showDate(end));
    return [start, end];
  }
  function showSummary() {
    const view = range();
    const stats = periodSummary(points, view[0], view[1]);
    write("mg-day-scope", `Resumo do período ${showDate(view[0])} a ${showDate(dateShift(view[1], -1))} · Receita ${recipe.id}`);
    write("mg-count", count(stats.total));
    write("mg-coverage", `${count(stats.withCurve)} com curva`);
    write("mg-outliers", stats.evaluated ? `${count(stats.outside)} de ${count(stats.evaluated)}` : "—");
    $("mg-outliers").title = "Soldas com média fora da faixa habitual de ao menos um sensor, entre as avaliadas no período.";
    write("mg-condition", health?.score == null ? "—" : `${health.score} / 100`);
    write("mg-condition-state", health ? `${health.label} · solda em foco` : "Sem curva em foco");
    $("mg-condition-state").dataset.tone = health?.tone ?? "unknown";
    const meter = $("mg-meter");
    meter.hidden = health?.score == null;
    meter.value = health?.score ?? 0;
  }
  function comparison() {
    const view = range();
    write("mg-comparison-scope", `${showDate(view[0])} a ${showDate(dateShift(view[1], -1))} · primeira metade × segunda metade das leituras · descritivo${Object.values(trends)[0]?.contexts > 1 ? " · contextos diferentes" : ""}`);
    const denominator = Math.max(5, ...Object.values(trends).map(change => Math.abs(change.global?.percentual ?? 0)));
    $("mg-comparison").replaceChildren(bars(sensors, sensor => {
      const change = trends[sensor.id]?.global;
      const name = element("span");
      name.append(colorDot(sensor), sensor.nome);
      return tableRow(name, change ? `${fmt(change.inicial)} → ${fmt(change.final)} ${sensor.unidade}` : "Amostra insuficiente",
        change?.percentual == null ? "—" : `${sign(change.percentual)}${fmt(change.percentual)}%`,
        bar(50 * (change?.percentual ?? 0) / denominator, sensor.cor, true));
    }));
  }
  function maintenance() {
    const history = stopData.historico, view = range();
    const summary = periodStops(activeStops(), view), ranked = summary.groups;
    const max = ranked[0]?.minutos || 1;
    write("mg-stop-scope", history ? `${count(summary.episodes.length)} episódios · ${duration(summary.minutes)} no período · sem filtro de receita` : "Histórico de paradas indisponível");
    $("mg-stops").replaceChildren(...(ranked.length ? [bars(ranked.slice(0,5), group => tableRow(
      group.nome.toLocaleLowerCase("pt-BR"), bar(100 * group.minutos / max), `${duration(group.minutos)} · ${count(group.episodios)}`,
    ))] : [element("p", null, history ? "Nenhuma parada no período selecionado." : "Histórico de paradas indisponível.")]));
  }
  async function showTrends() {
    const sensor = selectedSensor(), target = panel?.selecionada;
    $("mg-analysis-sensor").replaceChildren(colorDot(sensor), sensor.nome);
    const change = trends[sensorId], global = change?.global, per = change?.perWeld;
    const item = panel?.indicadores?.[sensorId];
    const condition = health?.components.find(c => c.sensor === sensorId);
    const run = longestDeviation(item?.graficos.solda ?? []);
    const start = run[0]?.p.ponto, end = run.at(-1)?.p.ponto;
    const signal = run[0]?.direction < 0 ? "abaixo" : "acima";
    const contextNote = change?.recentContexts > 1 ? ` · ${change.recentContexts} contextos diferentes; compare com cuidado` : "";
    if (per) {
      const difference = per.percentual == null ? leitura(Math.abs(per.delta), sensor.unidade) : `${fmt(Math.abs(per.percentual))}%`;
      const movement = per.direcao === "estavel" ? "ficou próxima" : `ficou ${per.delta > 0 ? "maior" : "menor"} em ${difference}`;
      write("mg-interpretation", `Nas últimas ${change.recentCount} soldas do período, a média do final ${movement} em relação ao início.`);
      write("mg-interpretation-note", `${change.recentValid} leituras válidas · ${per.por_grupo} soldas em cada ponta${contextNote} · análise descritiva`);
    } else {
      write("mg-interpretation", `Há ${change?.recentValid ?? 0} leituras válidas nas últimas ${change?.recentCount ?? 0} soldas do período.`);
      write("mg-interpretation-note", `São necessárias ao menos 8 leituras para comparar as pontas${contextNote}.`);
    }
    if (global) {
      const value = global.percentual == null ? leitura(Math.abs(global.delta), sensor.unidade) : `${fmt(Math.abs(global.percentual))}%`;
      write("mg-global", global.direcao === "estavel" ? "As médias das duas metades ficaram próximas." : `A média da segunda metade ficou ${global.delta > 0 ? "maior" : "menor"} em ${value}.`);
      write("mg-global-note", `${global.before} × ${global.after} leituras válidas no período${change.contexts > 1 ? ` · ${change.contexts} contextos` : ""}`);
    } else {
      write("mg-global", "Ainda faltam leituras no período.");
      write("mg-global-note", `${change?.valid ?? 0} válidas · mínimo de 4 em cada metade.`);
    }
    if (per) {
      const rate = per.delta_por_solda;
      write("mg-trend", per.direcao === "estavel" ? "As médias das pontas ficaram próximas." :
        `${rate < 0 ? "Queda" : "Alta"} média descritiva de ${leitura(Math.abs(rate), sensor.unidade)} por solda.`);
      write("mg-trend-note", `${per.soldas} leituras válidas nas últimas ${change.recentCount} soldas${contextNote}`);
    } else {
      write("mg-trend", "Ainda faltam leituras para comparar.");
      write("mg-trend-note", `${change?.recentValid ?? 0} válidas nas últimas ${change?.recentCount ?? 0} soldas · mínimo 8.`);
    }
    write("mg-profile-scope", target ? `Solda #${target.id} · ${sensor.nome} (${sensor.unidade})` : "Nenhuma solda com curva");
    write("mg-profile-note", run.length >= 3 ? `Trecho fora da faixa · pontos ${start} a ${end}` : item?.comparaveis ? "Faixa com soldas anteriores comparáveis, que podem anteceder o período" : "Referência ainda indisponível");
    comparison();
    if (!item || !target) return Plotly.purge($("mg-profile"));
    const node = $("mg-profile");
    await perfil(node, item.graficos.solda, sensor, `${target.id}-${sensorId}`, true, {marcarDesvios:false});
    if (!disposed) await Plotly.relayout(node, {
      "margin.b": 37, "margin.l":42, "xaxis.dtick":1, "xaxis.title": {text:"Ponto do ciclo",font:{size:10}},
      shapes:run.length >= 3 ? [{type:"rect",xref:"x",yref:"paper",x0:start,x1:end,y0:0,y1:1,
        fillcolor:"#edb46022",line:{width:0},layer:"below"}] : [],
    });
  }
  function generateChecks() {
    const target = panel?.selecionada;
    const sensorActions = (health?.components ?? []).filter(s => s.score != null && s.score < 85)
      .sort((a,b) => a.score - b.score).map(s => ({
        key:`sensor:${target.id}:${s.sensor}`, title:s.name, text:`${s.reason} ${s.action}`, tone:s.tone,
      }));
    const dayStops = activeStops().filter(stop => stop.inicio.slice(0,10) === focus);
    return [...sensorActions, ...dayStops.map(stop => ({
      key:`parada:${stop.id}`, title:`${stop.codigo} · ${stop.nome}`,
      text:`${(stop.motivos ?? []).join(" · ")} · ${duration(stop.minutos)}. ${stop.notas?.[0] ?? ""}`.trim(),
      tone:"watch",
    }))];
  }
  function renderChecks() {
    actions = generateChecks();
    const pending = actions.filter(a => !saved.some(s => s.item === a.key));
    write("mg-pending", checksReady ? count(pending.length) : "—");
    write("mg-completed", checksReady ? `${count(saved.length)} registradas` : "Registro indisponível");
    write("mg-check-date", showDate(focus));
    write("mg-check-summary", checksReady ? `${count(pending.length)} pendentes · ${count(saved.length)} registradas` : "Consultar sinais e paradas do dia");
    const cards = pending.map(action => {
      const card = element("article", "manager-check");
      card.dataset.tone = action.tone;
      card.append(element("h3", null, action.title), element("p", null, action.text));
      if (accessible && checksReady) {
        const button = element("button", "manager-link", "Registrar verificação →");
        button.type = "button";
        button.dataset.check = action.key;
        card.append(button);
      }
      return card;
    });
    for (const record of saved) {
      const card = element("article", "manager-check");
      card.dataset.tone = "good";
      card.append(element("h3", null, record.titulo), element("p", null, `${record.resultado} · ${record.responsavel} · ${new Date(record.hora).toLocaleString("pt-BR")}`));
      if (record.nota) card.append(element("p", null, record.nota));
      cards.push(card);
    }
    if (!cards.length) cards.push(element("p", null, "Sem verificações sugeridas para este dia e recorte."));
    $("mg-check-list").replaceChildren(...cards);
  }
  async function drawMap() {
    if (!map) return;
    const sensor = selectedSensor(), view = range();
    const node = $("mg-map-plot"), revisionAtStart = mapRevision;
    const visible = map.curvas.filter(curve => curve.datahora.slice(0,10) >= view[0] && curve.datahora.slice(0,10) < view[1]);
    const visibleIds = new Set(visible.map(curve => curve.id));
    const reliefCurves = (map.relevo?.curvas ?? []).filter(curve => visibleIds.has(curve.id));
    const scopedMap = {...map, curvas:visible, relevo:reliefCurves.length >= 2 ? {...map.relevo, curvas:reliefCurves} : null};
    const actualMode = scopedMap.relevo ? `desvios${mapMode}` : mapMode;
    write("mg-map-scope", `${sensor.nome} · ${count(scopedMap.relevo?.curvas.length ?? visible.length)} curvas no período`);
    write("mg-map-note", scopedMap.relevo ? `Desvio em relação à mediana de ${scopedMap.relevo.referencias} curvas anteriores, que podem anteceder o período` : "Leituras do período · relevo de referência indisponível ou menos de duas curvas");
    try {
      if (actualMode === "desvios3d") await drawRelief(node, scopedMap, sensor);
      else await mapaCurvas(node, scopedMap, sensor, actualMode);
    }
    catch (error) {
      if (disposed || mapRevision !== revisionAtStart) return;
      if (mapMode === "2d") throw error;
      mapMode = "2d";
      showSelectedButtons();
      await drawMap();
    }
  }
  async function loadMap() {
    mapRequest?.abort();
    const id = panel?.selecionada?.id;
    const version = ++mapRevision;
    map = null;
    if (!id) {
      Plotly.purge($("mg-map-plot"));
      write("mg-map-scope", "");
      write("mg-map-note", "Selecione uma solda com curva.");
      return;
    }
    mapRequest = new AbortController();
    write("mg-map-note", "Consultando as curvas comparáveis…");
    const next = await api(`soldas/${id}/mapa?sensor=${sensorId}`, {signal:mapRequest.signal});
    if (disposed || mapRevision !== version) return;
    map = next;
    await drawMap();
    if (disposed || mapRevision !== version) return;

  }
  async function update(weld = null, changeRecipe = false) {
    const n = ++revision;
    request?.abort();
    mapRequest?.abort();
    mapRevision++;
    request = new AbortController();
    const signal = request.signal;
    note("mg-status");
    if (changeRecipe || !points.length) {
      const latest = await recipeRows(recipe.id);
      if (!isCurrent(n)) return;
      rows = latest;
      if (changeRecipe) {
        compactControls($("mg-in"), recipe.entradas, "Todos");
        compactControls($("mg-out"), recipe.saidas, "Todos");
      }
      points = historicalSignals(matches(), catalog.sensor_order, sensors);
    }
    if (weld && rows.some(w => w.weld_id === Number(weld))) focus = dayOf(rows.find(w => w.weld_id === Number(weld)));
    const stopPeriods = stopData.historico?.periodos ?? [];
    $("mg-day").min = [recipe.inicio, ...stopPeriods.map(p => p.inicio)].sort()[0];
    $("mg-day").max = [catalog.fim, ...stopPeriods.map(p => p.fim)].sort().at(-1);
    $("mg-day").value = focus;
    const view = range();
    for (const id of ["mg-explore-start", "mg-explore-end"]) { $(id).min = view[0]; $(id).max = dateShift(view[1], -1); }
    if (exploreStart < view[0] || exploreEnd >= view[1]) {
      exploreStart = view[0]; exploreEnd = dateShift(view[1], -1);
      $("mg-explore-start").value = exploreStart; $("mg-explore-end").value = exploreEnd;
    }
    write("mg-day-text", showDate(focus));
    const days = [...new Set(points.map(p => dayOf(p.row)))];
    $("mg-prev").disabled = !days.some(d => d < focus);
    $("mg-next").disabled = !days.some(d => d > focus);
    const dayPoints = points.filter(p => dayOf(p.row) === focus);
    dayRows = dayPoints.map(p => p.row);
    const candidates = dayRows.filter(row => row.points > 0);
    const target = candidates.find(row => row.weld_id === Number(weld)) ?? candidates.at(-1);
    populateFocusOptions(target?.weld_id);
    const query = new URLSearchParams({receita:recipe.id, solda:target?.weld_id ?? ""});
    const checks = accessRequest(`checks?dia=${focus}&receita=${recipe.id}`).then(r => ({ok:true, rows:r.registros}))
      .catch(() => ({ok:false, rows:[]}));
    const [next, verification] = await Promise.all([
      target ? api(`painel/executivo?${query}`, {signal}) : Promise.resolve(null), checks,
    ]);
    if (!isCurrent(n)) return;
    panel = next;
    requestedWeld = target?.weld_id ?? null;
    saved = verification.rows;
    checksReady = verification.ok;
    health = panel ? equipmentHealth(panel, sensors) : null;
    trends = trendReadings(matches(), range(), catalog, sensors);
    maintenance();
    showSelectedButtons();
    showSummary();
    renderChecks();
    currentURL();
    await Promise.allSettled([updateHistory(), showTrends(), loadMap()]).then(results => {
      for (const result of results) if (result.status === "rejected" && isCurrent(n)) errors(result.reason);
    });

  }
  function showDay() {
    const body = dialog(`Soldas de ${showDate(focus)}`);
    if (!dayRows.length) return textLines(body, ["Nenhuma solda neste dia e recorte."]);
    body.append(bars([...dayRows].reverse(), row => {
      const open = element("button", "manager-link", `#${row.weld_id}`);
      open.type = "button";
      open.disabled = !row.points;
      open.addEventListener("click", () => { $("mg-dialog").close(); select(dayOf(row), row.weld_id); });
      return tableRow(open, showTime(row.recorded_at), `${row.material_in} → ${row.material_out}`, `${count(row.points)} pontos`);
    }));
  }
  function showRecipePattern() {
    const target = dayRows.find(row => row.recipe_id === recipe.id && row.weld_id === requestedWeld && dayOf(row) === focus);
    const before = target?.recorded_at ?? dateShift(focus, 1);
    const body = dialog(`Padrão histórico · Receita ${recipe.id}`);
    const scope = target ? `Solda #${target.weld_id} · ${showTime(target.recorded_at)} · Materiais ${target.material_in} → ${target.material_out}`
      : `Histórico até ${showDate(focus)} · Sem solda com curva em foco`;
    body.append(element("p", null, scope));
    const cards = element("div", "manager-recipe-pattern");
    const range = (ref, unit) => `${leitura(ref.center, unit)} de valor típico · faixa de ${fmt(ref.low)} a ${leitura(ref.high, unit)}`;
    for (const item of recipePattern(rows, recipe.id, before, target, catalog)) {
      const card = element("article", "manager-card");
      const heading = element("h3");
      heading.append(colorDot(sensors.find(sensor => sensor.id === item.id)), item.nome);
      card.append(heading);
      if (Number.isFinite(item.value)) card.append(element("p", null, `Média da solda · ${leitura(item.value, item.unidade)}`));
      if (item.context) {
        const { context, direction } = item;
        const label = {below:"Abaixo da faixa", above:"Acima da faixa", within:"Dentro da faixa histórica"};
        if (direction) {
          const status = element("strong", "manager-status", label[direction]);
          status.dataset.tone = direction === "within" ? "good" : "watch";
          card.append(status);
        }
        card.append(element("p", null, range(context, item.unidade)));
        card.append(element("small", null, `${context.n} soldas com os mesmos materiais, dimensões e configuração de pontos · ${showDate(context.start)} a ${showDate(context.end)}`));
      } else if (target) {
        card.append(element("p", null, `Comparação indisponível · ${item.comparableCount} de ${item.contextMinimum} soldas nas mesmas condições`));
      }
      card.append(element("small", "manager-pattern-general", item.general
        ? `Receita inteira · ${range(item.general, item.unidade)} · ${count(item.general.n)} soldas`
        : `Receita inteira · ${item.generalCount} de ${item.generalMinimum} soldas para estimar a faixa`));
      cards.append(card);
    }
    body.append(cards, element("p", null, "A faixa mostra onde ficaram as 90% centrais das médias históricas. A comparação usa as primeiras 30 soldas nas mesmas condições. Os critérios de qualidade seguem os limites da engenharia."));
  }
  function showEvidence() {
    const sensor = selectedSensor(), change = trends[sensorId];
    const body = dialog(`Evidências · ${sensor.nome}`);
    const view = range();
    const lines = [`Receita ${recipe.id} · ${showDate(view[0])} a ${showDate(dateShift(view[1], -1))}. Análises descritivas das médias das soldas, após filtros de materiais.`];
    if (change?.contexts > 1) lines.push(`O período reúne ${change.contexts} contextos de materiais, dimensões ou MeasP. A diferença pode refletir mudanças no processo ou na mistura de contextos.`);
    if (change?.global) lines.push(`Primeira metade: ${change.global.before} leituras, média ${leitura(change.global.inicial, sensor.unidade)}. Segunda metade: ${change.global.after} leituras, média ${leitura(change.global.final, sensor.unidade)}.`);
    else lines.push(`Há ${change?.valid ?? 0} leituras válidas no período. São necessárias ao menos 4 em cada metade.`);
    if (change?.perWeld) {
      const {inicial, final, ic95, por_grupo} = change.perWeld;
      lines.push(`Últimas ${change.recentCount} soldas do período: ${change.recentValid} leituras válidas; ${por_grupo} em cada ponta. Médias de ${leitura(inicial, sensor.unidade)} a ${leitura(final, sensor.unidade)}. ${simpleChange(change.perWeld, sensor.unidade)}`);
      if (ic95) lines.push(`Intervalo de 95% para a diferença de ${fmt(ic95[0])} a ${leitura(ic95[1], sensor.unidade)}.`);
    }
    textLines(body, lines);
    if (change?.ids.length) body.append(element("p", null, `Últimas soldas incluídas · ${change.ids.map(id => "#"+id).join(", ")}.`));
    const more = element("button", "manager-link", "Abrir análises detalhadas e registro da solda →");
    more.type = "button";
    more.disabled = !panel;
    more.onclick = () => { $("mg-dialog").close(); openRecord(panel.selecionada, sensorId, $("mg-in").value, $("mg-out").value); };
    body.append(more);
  }
  function showStops() {
    const view = range();
    const body = dialog(`Paradas no período · ${showDate(view[0])} a ${showDate(dateShift(view[1], -1))}`);
    const cover = coverageText(stopData.historico);
    if (cover) body.append(element("p", null, `Períodos da planilha · ${cover}`));
    const list = periodStops(activeStops(), view).episodes.reverse();
    if (!list.length) return body.append(element("p", null, "O histórico detalhado ainda não está disponível."));
    const reasons = new Map();
    for (const stop of list) for (const reason of stop.motivos ?? []) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    const leaders = [...reasons].sort((a,b) => b[1]-a[1]).slice(0,3);
    body.append(element("h3", null, "Motivos mais registrados"));
    body.append(bars(leaders, ([reason, times]) => tableRow(reason, `${times} episódios`)));
    for (const stop of list) {
      const details = element("details", "manager-check");
      details.append(element("summary", null, `${showTime(stop.inicio)} · ${stop.codigo} ${stop.nome} · ${duration(stop.minutos)}`));
      details.append(element("p", null, (stop.motivos ?? []).join(" · ")));
      for (const n of stop.notas ?? []) details.append(element("p", null, n));
      const open = element("button", "manager-link", "Ver data no painel →");
      open.type = "button";
      open.onclick = () => { $("mg-dialog").close(); select(stop.inicio.slice(0,10), null); };
      details.append(open);
      body.append(details);
    }
  }
  function showForecast() {
    const body = dialog("Previsão de falha · Em validação");
    const report = panel?.validacao, model = report?.modelos?.curvas;
    const lines = ["Objetivo de investigação: corretiva elétrica inesperada da soldadora nas próximas 8 horas."];
    if (report?.inicio && report?.fim) lines.push(`Janela avaliada de ${showDate(report.inicio)} a ${showDate(report.fim)}.`);
    if (model?.antecipadas) lines.push(`Aviso com pelo menos 30 minutos de antecedência em ${model.antecipadas.casos} de ${model.antecipadas.total} janelas com parada. ${fmt(model.avisos_sem_registro_por_100)} avisos sem parada registrada a cada 100 janelas.`);
    else lines.push("Ainda faltam janelas com soldas e paradas no mesmo período para avaliar o desempenho.");
    if (panel?.previsao?.fora_cobertura) lines.push("A solda selecionada está fora da cobertura avaliada de paradas.");
    textLines(body, lines);
  }
  function applyPeriod() {
    const view = range();
    exploreStart = view[0]; exploreEnd = dateShift(view[1], -1);
    $("mg-explore-start").min = view[0]; $("mg-explore-start").max = exploreEnd;
    $("mg-explore-end").min = view[0]; $("mg-explore-end").max = exploreEnd;
    $("mg-explore-start").value = exploreStart; $("mg-explore-end").value = exploreEnd;
    const allowed = new Set(matches().filter(row => dayOf(row) >= view[0] && dayOf(row) < view[1]).map(row => row.weld_id));
    if (comparisonIds.some(id => !allowed.has(id))) {
      comparisonIds = []; comparisonPanels = []; comparisonRevision++; comparisonRequest?.abort();
      $("mg-compare-card").hidden = true;
      write("mg-compare-selection", "Seleção anterior fora do período; selecione as soldas novamente.");
    }
    if (focus < view[0] || focus >= view[1]) {
      const target = matches().filter(row => row.points > 0 && allowed.has(row.weld_id)).at(-1);
      focus = target ? dayOf(target) : dateShift(view[1], -1);
      return update(target?.weld_id ?? null);
    }
    populateFocusOptions();
    trends = trendReadings(matches(), view, catalog, sensors);
    showSelectedButtons(); showSummary(); maintenance();
    return Promise.allSettled([updateHistory(), showTrends(), drawMap()]).then(results => {
      for (const result of results) if (result.status === "rejected") errors(result.reason);
    });
  }
  function showDates() {
    const body = dialog("Período do gráfico");
    const form = element("form");
    const fields = range();
    ["De","Até"].forEach((name,i) => {
      const label = element("label", null, name);
      const input = element("input");
      input.type = "date";
      input.name = i ? "fim" : "inicio";
      input.required = true;
      input.value = i ? dateShift(fields[i],-1) : fields[i];
      label.append(input);
      form.append(label);
    });
    const submit = element("button", "primary", "Aplicar período");
    submit.type = "submit";
    form.append(submit);
    form.onsubmit = event => {
      event.preventDefault();
      const data = new FormData(form), start = data.get("inicio"), end = data.get("fim");
      if (start > end) {
        form.elements.fim.setCustomValidity("A data final deve vir depois da inicial.");
        form.elements.fim.reportValidity();
        return;
      }
      customRange = [start, end];
      rangeMode = "custom";
      $("mg-dialog").close();
      showSelectedButtons();
      applyPeriod().catch(errors);
    };
    form.oninput = () => form.elements.fim.setCustomValidity("");
    body.append(form);
  }
  function showCheck(key) {
    const action = actions.find(a => a.key === key);
    if (!action || !accessible) return;
    const body = dialog(`Registrar verificação · ${action.title}`);
    const form = element("form"), label = element("label", null, "Resultado"), result = element("select");
    for (const value of ["Conferido, dentro do padrão", "Desvio confirmado", "Encaminhado para manutenção"]) result.append(new Option(value));
    label.append(result);
    const comment = element("label", null, "Observação");
    const text = element("textarea");
    text.maxLength = 500;
    comment.append(text);
    const button = element("button", "primary", "Registrar");
    button.type = "submit";
    const status = element("p");
    status.setAttribute("role", "status");
    form.append(label, comment, status, button);
    form.onsubmit = async event => {
      event.preventDefault();
      button.disabled = true;
      try {
        await accessRequest("check", {dia:focus, receita:recipe.id, item:key, titulo:action.title, resultado:result.value, nota:text.value});
        $("mg-dialog").close();
        await update(requestedWeld);
      } catch (error) {
        status.textContent = error.message;
      } finally { button.disabled = false; }
    };
    body.append(form);
  }

  async function changeSensor(id) {
    if (!sensors.some(sensor => sensor.id === id) || sensorId === id) return;
    sensorId = id;
    showSelectedButtons();
    root.querySelectorAll("[data-sensor]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.sensor === id)));
    const view = range();
    write("mg-history-context", `${showDate(focus)} · ${selectedSensor().nome} · ${showDate(view[0])} a ${showDate(dateShift(view[1], -1))}`);
    await Promise.allSettled([showTrends(), loadMap(), drawComparison()]).then(results => {
      for (const result of results) if (result.status === "rejected") errors(result.reason);
    });
  }
  function populateFocusOptions(targetId = requestedWeld) {
    const select = $("mg-weld");
    const view = range();
    const candidates = matches().filter(row => row.points > 0 && dayOf(row) >= exploreStart && dayOf(row) <= exploreEnd && dayOf(row) >= view[0] && dayOf(row) < view[1]);
    const target = rows.find(row => row.weld_id === Number(targetId));
    const options = candidates.map(row => new Option(`#${row.weld_id} · ${showTime(row.recorded_at)}`, String(row.weld_id)));
    if (target?.points > 0 && !candidates.some(row => row.weld_id === target.weld_id))
      options.unshift(new Option(`#${target.weld_id} · em foco (fora do período)`, String(target.weld_id)));
    select.replaceChildren(...options); select.disabled = !options.length;
    if (target && options.some(option => option.value === String(target.weld_id))) select.value = String(target.weld_id);
    else if (options.length) select.selectedIndex = -1;
  }
  function chooseWelds() {
    if (!exploreStart || !exploreEnd || !$("mg-explore-start").checkValidity() || !$("mg-explore-end").checkValidity() || exploreStart > exploreEnd) {
      $("mg-explore-end").reportValidity(); return;
    }
    const view = range();
    const candidates = matches().filter(row => row.points > 0 && dayOf(row) >= exploreStart && dayOf(row) <= exploreEnd && dayOf(row) >= view[0] && dayOf(row) < view[1]);
    const body = dialog(`Selecionar soldas · ${showDate(exploreStart)} a ${showDate(exploreEnd)}`);
    body.append(element("p", null, `${count(candidates.length)} soldas com curva neste período e filtro de materiais. Escolha até 8 para sobrepor os sinais.`));
    if (!candidates.length) return body.append(element("p", null, "Nenhuma solda com curva neste período."));
    const search = element("input"); search.type = "search"; search.placeholder = "Buscar pelo número da solda";
    search.setAttribute("aria-label", "Buscar solda pelo número");
    const list = element("div", "manager-multi-weld");
    const selected = new Set(comparisonIds.filter(id => candidates.some(row => row.weld_id === id)));
    const hint = element("p"); const message = element("p"); message.setAttribute("role", "status");
    function renderChoices() {
      const matching = [...candidates].reverse().filter(row => String(row.weld_id).includes(search.value.trim()));
      list.replaceChildren(...matching.slice(0, 100).map(row => {
        const label = element("label", "manager-weld-choice");
        const checkbox = element("input"); checkbox.type = "checkbox"; checkbox.checked = selected.has(row.weld_id);
        checkbox.onchange = () => {
          if (checkbox.checked && selected.size >= 8) { checkbox.checked = false; message.textContent = "Selecione no máximo 8 soldas."; return; }
          if (checkbox.checked) selected.add(row.weld_id); else selected.delete(row.weld_id);
          message.textContent = `${count(selected.size)} de 8 selecionadas.`;
        };
        label.append(checkbox, document.createTextNode(`#${row.weld_id} · ${showTime(row.recorded_at)} · ${row.material_in} → ${row.material_out}`));
        return label;
      }));
      hint.textContent = matching.length > 100 ? `Mostrando 100 de ${count(matching.length)} resultados. Busque pelo número para encontrar outra solda.` : `${count(matching.length)} solda(s) encontradas.`;
    }
    search.oninput = renderChoices; renderChoices();
    const submit = element("button", "primary", "Comparar soldas selecionadas"); submit.type = "button";
    submit.onclick = async () => {
      const ids = [...selected];
      if (!ids.length || ids.length > 8) { message.textContent = "Selecione entre 1 e 8 soldas."; return; }
      submit.disabled = true; message.textContent = "Carregando curvas…";
      comparisonRequest?.abort(); comparisonRequest = new AbortController();
      const n = ++comparisonRevision;
      try {
        const results = await Promise.all(ids.map(id => api(`painel/executivo?${new URLSearchParams({receita:recipe.id, solda:id})}`, {signal:comparisonRequest.signal})));
        if (disposed || n !== comparisonRevision) return;
        comparisonIds = ids; comparisonPanels = results; $("mg-dialog").close();
        write("mg-compare-selection", `${count(ids.length)} solda(s) selecionada(s)`);
        $("mg-compare-card").hidden = false;
        await drawComparison();
        $("mg-compare-card").scrollIntoView({behavior:"smooth", block:"nearest"});
      } catch (error) { if (error.name !== "AbortError") message.textContent = error.message || "Não foi possível carregar as curvas."; }
      finally { submit.disabled = false; }
    };
    body.append(search, hint, list, message, submit);
  }
  function drawComparison() {
    if (!comparisonPanels.length || $("mg-compare-card").hidden) return Promise.resolve();
    const sensor = selectedSensor(), colors = ["#256ec4", "#138773", "#aa751a", "#8057bb", "#c45151", "#408ba7", "#975c79", "#535f72"];
    const traces = comparisonPanels.map((item, i) => {
      const curve = item.indicadores?.[sensor.id]?.graficos?.solda ?? [];
      return {type:"scatter", mode:"lines", name:`#${item.selecionada.id}`, x:curve.map(p => p.ponto), y:curve.map(p => p.valor),
        line:{color:colors[i], width:2}, connectgaps:false,
        hovertemplate:`Solda #${item.selecionada.id}<br>Ponto %{x}<br>%{y:.3f} ${sensor.unidade}<extra></extra>`};
    });
    write("mg-compare-scope", `${sensor.nome} (${sensor.unidade}) · ${count(traces.length)} solda(s) · leituras por ponto do ciclo`);
    return Plotly.react($("mg-compare-plot"), traces, {height:320, margin:{l:55,r:20,t:12,b:55},
      paper_bgcolor:"transparent", plot_bgcolor:"transparent", xaxis:{title:{text:"Ponto do ciclo"}},
      yaxis:{title:{text:sensor.unidade}}, legend:{orientation:"h"}, hovermode:"closest"},
      {responsive:true, displaylogo:false});
  }

  $("mg-recipe").replaceChildren(...recipes.map(r => new Option(String(r.id), String(r.id))));
  $("mg-recipe").value = initial.id;
  $("mg-sensor").replaceChildren(...sensors.map(s => new Option(s.nome, s.id)));
  $("mg-explore-start").value = exploreStart; $("mg-explore-end").value = exploreEnd;
  for (const id of ["mg-range-start", "mg-range-end"]) {
    listen($(id), "input", () => {
      const start = $("mg-range-start"), end = $("mg-range-end");
      if (Number(start.value) > Number(end.value)) {
        if (id === "mg-range-start") end.value = start.value; else start.value = end.value;
      }
      updateRangeLabel();
    });
    listen($(id), "change", () => {
      customRange = updateRangeLabel(); rangeMode = "custom";
      showSelectedButtons(); applyPeriod().catch(errors);
    });
  }
  root.hidden = false;
  $("legacy-dashboard").hidden = true;
  document.body.classList.add("is-manager");
  listen(root, "change", event => {
    const id = event.target.id;
    if (id === "mg-recipe") {
      recipe = recipes.find(r => r.id === Number(event.target.value));
      focus = recipe.fim;
      exploreStart = focus; exploreEnd = focus;
      $("mg-explore-start").value = focus; $("mg-explore-end").value = focus;
      comparisonIds = []; comparisonPanels = []; comparisonRevision++; comparisonRequest?.abort();
      $("mg-compare-card").hidden = true; write("mg-compare-selection", "Nenhuma solda selecionada para comparação.");
      points = [];
      rangeMode = "all";
      update(null, true).catch(errors);
    } else if (id === "mg-in" || id === "mg-out") {
      points = historicalSignals(matches(), catalog.sensor_order, sensors);
      comparisonIds = []; comparisonPanels = []; comparisonRevision++; comparisonRequest?.abort();
      $("mg-compare-card").hidden = true; write("mg-compare-selection", "Nenhuma solda selecionada para comparação.");
      select(focus, null);
    } else if (id === "mg-day" && event.target.value) select(event.target.value, null);
    else if (id === "mg-weld") select(focus, event.target.value);
    else if (id === "mg-sensor") changeSensor(event.target.value);
    else if (id === "mg-explore-start" || id === "mg-explore-end") {
      exploreStart = $("mg-explore-start").value;
      exploreEnd = $("mg-explore-end").value;
      $("mg-explore-end").setCustomValidity(exploreStart && exploreEnd && exploreStart > exploreEnd ? "A data final deve ser igual ou posterior à inicial." : "");
      if (exploreStart && exploreEnd && exploreStart <= exploreEnd) populateFocusOptions();
    }
  });
  listen(root, "click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.sensor) return changeSensor(button.dataset.sensor);
    if (button.dataset.view || button.dataset.range) {
      mode = button.dataset.view ?? mode;
      rangeMode = button.dataset.range ?? rangeMode;
      showSelectedButtons();
      if (button.dataset.range) applyPeriod().catch(errors);
      else updateHistory().catch(errors);
      return;
    }
    if (button.dataset.map) {
      mapMode = button.dataset.map;
      showSelectedButtons();
      drawMap().catch(errors);
      return;
    }
    if (button.dataset.check) return showCheck(button.dataset.check);
    if (button.id === "mg-prev" || button.id === "mg-next") {
      const days = [...new Set(points.map(p => dayOf(p.row)))];
      const day = button.id === "mg-prev" ? days.filter(d => d < focus).at(-1) : days.find(d => d > focus);
      if (day) select(day, null);
      return;
    }
    if (button.id === "mg-refresh") {
      refreshData();
      return Promise.all([api("manutencao").then(data => { stopData = data; maintenance(); }), update(requestedWeld, true)]).catch(errors);
    }
    if (button.id === "mg-dates") return showDates();
    if (button.dataset.action === "choose-welds") return chooseWelds();
    switch (button.dataset.action) {
      case "day": return showDay();
      case "recipe-pattern": return showRecipePattern();
      case "evidence": return showEvidence();
      case "stops": return showStops();
      case "forecast": return showForecast();
      case "record": if (panel) return openRecord(panel.selecionada, sensorId, $("mg-in").value, $("mg-out").value); break;
      case "expand-map":
        expanded = !expanded;
        $("mg-map-card").classList.toggle("map-expanded", expanded);
        button.setAttribute("aria-expanded", String(expanded));
        if (map) Plotly.Plots.resize($("mg-map-plot"));
        break;
    }
  });
  listen(document, "keydown", event => {
    if (event.key === "Escape" && expanded) {
      expanded = false;
      $("mg-map-card").classList.remove("map-expanded");
      root.querySelector("[data-action=expand-map]").setAttribute("aria-expanded","false");
      if (map) Plotly.Plots.resize($("mg-map-plot"));
    }
  });
  const requestedDay = params.get("dia");
  if (requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) && requestedDay >= initial.inicio && requestedDay <= initial.fim) focus = requestedDay;
  exploreStart = focus; exploreEnd = focus;
  $("mg-explore-start").value = focus; $("mg-explore-end").value = focus;
  const ready = Promise.allSettled([
    update(params.get("solda"), true),
    api("manutencao").then(data => {
      if (disposed) return;
      stopData = data;
      maintenance();
      renderChecks();
      if (points.length) return updateHistory();
    }),
  ]).then(results => {
    for (const result of results) if (result.status === "rejected") errors(result.reason);
  });
  return {ready, dispose() {
    disposed = true;
    handlers.abort();
    request?.abort();
    mapRequest?.abort();
    comparisonRequest?.abort(); comparisonRevision++;
    if ($("mg-dialog").open) $("mg-dialog").close();
    $("mg-map-card").classList.remove("map-expanded");
    for (const id of ["mg-history-plot","mg-map-plot","mg-profile","mg-compare-plot"]) Plotly.purge($(id));
    root.hidden = true;
    document.body.classList.remove("is-manager");
  }};
}
