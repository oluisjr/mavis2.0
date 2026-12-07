import { ampliarTrecho, perfil, sequencia as graficoSequencia, tendencia } from "./charts.js";
import { criarMonitor } from "./monitor.js";
import { $, api, count, element, feedback, fmt, formaCiclo, leitura, showDate, showTime, tableRow, textoMudanca } from "./ui.js";

const state = {
  catalog: null, sensor: "CORRENTE", page: 1, pageSize: 25,
  filters: new URLSearchParams(), request: null, monitor: null,
};
let filterTimer = null;
const activeSensor = () => state.catalog.sensores.find(sensor => sensor.id === state.sensor);

function selectOptions(select, options, placeholder, selected = "") {
  select.replaceChildren(new Option(placeholder, ""), ...options.map(([value, label]) => new Option(label, value)));
  select.value = selected;
  if (select.selectedIndex === -1) select.selectedIndex = 0;
}

function refreshMaterialOptions() {
  const recipe = $("recipe").value;
  const source = recipe
    ? state.catalog.receitas.filter(item => String(item.id) === recipe)
    : state.catalog.receitas;
  for (const [id, name] of [["entry", "entradas"], ["exit", "saidas"]]) {
    const values = [...new Set(source.flatMap(item => item[name]))].sort((a, b) => a - b);
    selectOptions($(id), values.map(value => [value, `Código ${value}`]), "Todos", $(id).value);
  }
}

function setFilters() {
  state.filters = new URLSearchParams([...new FormData($("filters"))].filter(([, value]) => value !== ""));
  state.page = 1;
  const { inicio, fim } = state.catalog;
  const periodo = `${showDate(state.filters.get("inicio") || inicio)} a ${showDate(state.filters.get("fim") || fim)}`;
  const entrada = state.filters.get("entrada");
  const saida = state.filters.get("saida");
  $("filter-summary").textContent = entrada || saida
    ? `${periodo} · Material ${entrada || "todos"} / ${saida || "todos"}` : periodo;
}

function initialFilters() {
  const catalog = state.catalog;
  const principal = catalog.receitas.reduce((a, b) => (b.soldas > a.soldas ? b : a));
  selectOptions($("recipe"), catalog.receitas.map(item => [item.id, item.id]), "Todas as receitas", principal.id);
  refreshMaterialOptions();
  for (const id of ["start", "end"]) {
    $(id).min = catalog.inicio;
    $(id).max = catalog.fim;
  }
  $("start").value = principal.inicio;
  $("end").value = principal.fim;
  setFilters();
}

function renderSensors(id) {
  $(id).replaceChildren(...state.catalog.sensores.map((sensor) => {
    const button = element("button", null, sensor.nome);
    button.type = "button";
    button.setAttribute("aria-pressed", String(sensor.id === state.sensor));
    button.addEventListener("click", () => {
      if (state.sensor === sensor.id) return;
      state.sensor = sensor.id;
      for (const tab of $(id).children) tab.setAttribute("aria-pressed", String(tab === button));
      loadView();
    });
    return button;
  }));
}

function metricCard(label, value, unit, footnote) {
  const card = element("div", "card metric-card");
  const dl = element("dl");
  const figure = element("dd", null, value);
  if (unit) figure.append(" ", element("span", "unit", unit));
  dl.append(element("dt", null, label), figure);
  card.append(dl);
  if (footnote) card.append(element("p", null, footnote));
  return card;
}

function navLink(href, text) {
  const link = element("a", null, text);
  link.href = href;
  link.dataset.nav = "";
  return link;
}

function drawList(result) {
  $("list-count").textContent = `${count(result.total)} soldas no recorte. Selecione um número para abrir a curva.`;
  const pages = Math.max(1, Math.ceil(result.total / state.pageSize));
  $("page-count").textContent = `Página ${state.page} de ${pages}`;
  $("prev-page").disabled = state.page <= 1;
  $("next-page").disabled = state.page >= pages;
  $("list-empty").hidden = result.soldas.length > 0;
  $("weld-table").hidden = result.soldas.length === 0;
  $("weld-body").replaceChildren(...result.soldas.map((row) => tableRow(
    navLink(`/soldas/${row.id}`, `#${row.id}`), showTime(row.datahora), row.receita,
    `${row.entrada ?? "—"} / ${row.saida ?? "—"}`, row.pontos ? count(row.pontos) : "—",
    element("span", row.pontos ? "pill" : "pill neutral", row.pontos ? "Curva" : "Resumo"),
  )));
}

function drawMetadata(solda) {
  const info = [
    ["Receita", solda.receita], ["Data e hora", showTime(solda.datahora)], ["MeasP", solda.measp ?? "—"],
    ["Código de entrada", solda.entrada ?? "—"], ["Código de saída", solda.saida ?? "—"],
    ["Espessura E / S (mm)", `${fmt(solda.espessura_entrada)} / ${fmt(solda.espessura_saida)}`],
    ["Largura E / S (mm)", `${fmt(solda.largura_entrada)} / ${fmt(solda.largura_saida)}`],
  ];
  $("weld-meta").replaceChildren(...info.map(([label, value]) => {
    const item = element("div");
    item.append(element("dt", null, label), element("dd", null, value));
    return item;
  }));
}

function mostrarMudanca(id, dados, sensor) {
  const texto = element("strong", null, textoMudanca(dados, sensor.unidade));
  $(id).replaceChildren(texto);
  if (dados) {
    $(id).append(` · ${fmt(dados.inicial)} → ${leitura(dados.final, sensor.unidade)}`);
    $(id).title = `Medianas dos primeiros e últimos ${dados.intervalos} registros válidos`;
  } else {
    $(id).title = "";
  }
}

function mostrarTendencias(result, sensor, key) {
  const { ciclo, sequencia, solda, global: historico } = result;
  $("detail-cycle").hidden = !ciclo;
  if (ciclo) {
    $("detail-cycle-form").textContent = formaCiclo(ciclo);
    $("detail-cycle-values").replaceChildren(...ciclo.trechos.map((item, i) => {
      const bloco = element("div");
      bloco.title = `Mediana dos pontos ${item.inicio} a ${item.fim}`;
      bloco.append(element("dt", null, ["Início", "Meio", "Fim"][i]),
        element("dd", null, leitura(item.mediana, sensor.unidade)));
      return bloco;
    }));
  }

  $("detail-global-scope").textContent = `Receita ${solda.receita} · Patamar mensal`;
  mostrarMudanca("detail-global-read", historico.nivel.mudanca, sensor);
  $("detail-global-amplitude").textContent = `Oscilação · ${textoMudanca(historico.oscilacao.mudanca, sensor.unidade)}`;
  const globalPlot = $("detail-global-plot");
  globalPlot.hidden = !historico.nivel.validas;
  const serie = sequencia?.serie ?? [];
  const atual = serie.some(item => item.selecionada);
  $("detail-sequence-scope").textContent = sequencia
    ? `Mediana por solda · ${sequencia.anteriores} anteriores${atual ? " + atual" : ""}` : "Curvas anteriores comparáveis";
  mostrarMudanca("detail-sequence-read", sequencia?.patamar, sensor);
  $("detail-sequence-amplitude").textContent = `Oscilação · ${textoMudanca(sequencia?.amplitude, sensor.unidade)}`;
  const sequencePlot = $("detail-sequence-plot");
  sequencePlot.hidden = serie.length < 2;
  return Promise.all([
    globalPlot.hidden ? null : tendencia(globalPlot, historico.nivel.serie, sensor, key, true),
    sequencePlot.hidden ? null : graficoSequencia(sequencePlot, serie, sensor, key),
  ]);
}

function drawDetails(result, sensor, key) {
  const { solda, curva, referencias, estatisticas, trechos } = result;
  $("page-title").textContent = `Solda #${solda.id}`;
  $("page-subtitle").textContent = `Receita ${solda.receita} · ${showTime(solda.datahora)} · Material ${solda.entrada ?? "—"} / ${solda.saida ?? "—"} · ${solda.pontos ? count(solda.pontos) + " pontos" : "Resumo histórico"}`;
  drawMetadata(solda);
  $("detail-source").textContent = solda.pontos
    ? `${count(solda.pontos)} pontos de origem ${solda.origem}`
    : "Resumo histórico importado do Excel";
  const hasCurve = curva.length > 0 && estatisticas.validos > 0;
  const comparable = Boolean(estatisticas?.comparaveis);
  $("reference-badge").classList.toggle("neutral", !comparable);
  $("reference-badge").textContent = comparable
    ? `${referencias} soldas de referência`
    : solda.pontos ? `${referencias} referências · mínimo 12` : "Resumo histórico";
  $("curve-description").textContent = comparable
    ? "Referência de soldas anteriores com a mesma receita, códigos de material e MeasP."
    : solda.pontos ? "A faixa histórica requer 12 curvas anteriores comparáveis." : "Registro com média por sensor.";
  $("weld-chart").hidden = !hasCurve;
  $("detail-chart-footer").hidden = !hasCurve;
  feedback("detail-empty", hasCurve ? "" : solda.pontos
    ? "Sem leituras válidas para este sensor." : "Curva ponto a ponto indisponível para esta solda.");
  $("detail-metrics").replaceChildren(
    metricCard(hasCurve ? "Mediana" : "Média registrada",
      fmt(hasCurve ? estatisticas.mediana : solda.media), sensor.unidade,
      hasCurve ? `Média ${fmt(solda.media)} ${sensor.unidade}` : sensor.nome),
    ...(hasCurve ? [
      metricCard("Amplitude P95–P05", fmt(estatisticas.faixa90), sensor.unidade,
        `Mín. ${fmt(estatisticas.minimo)} · Máx. ${fmt(estatisticas.maximo)}`),
      metricCard("Salto ponto a ponto", fmt(estatisticas.passo95), sensor.unidade,
        `P95 de saltos · Pico local P99 ${fmt(estatisticas.pico99)}`),
      metricCard("Pontos fora da faixa", comparable ? count(estatisticas.fora) : "—", "",
        comparable ? `${count(estatisticas.comparaveis)} comparáveis · Maior trecho ${estatisticas.maior_trecho}` : "Referência insuficiente"),
    ] : []),
  );
  $("deviations").hidden = !comparable;
  $("sections-table").hidden = !trechos.length;
  if (comparable) {
    $("sections-summary").textContent = trechos.length
      ? `${count(trechos.length)} trechos contíguos acima ou abaixo da faixa empírica P05–P95.`
      : "Todos os pontos comparáveis ficaram dentro da faixa histórica.";
    $("sections-body").replaceChildren(...trechos.map((part) => {
      const zoom = element("button", "button table-button", "Ampliar");
      zoom.type = "button";
      zoom.setAttribute("aria-label", `Ampliar pontos ${part.inicio} a ${part.fim}`);
      zoom.addEventListener("click", () => {
        $("weld-chart").scrollIntoView({ block: "center" });
        ampliarTrecho($("weld-chart"), part, curva.at(-1).ponto);
      });
      return tableRow(
        part.inicio === part.fim ? part.inicio : `${part.inicio}–${part.fim}`,
        part.pontos, part.direcao, `${fmt(part.afastamento)} ${sensor.unidade}`, zoom,
      );
    }));
  }
  return Promise.all([
    mostrarTendencias(result, sensor, key),
    hasCurve ? perfil($("weld-chart"), curva, sensor, key) : null,
  ]);
}

function page() {
  const detail = location.pathname.match(/^\/soldas\/(\d+)$/);
  if (detail) return { type: "detail", weld: detail[1] };
  return { type: location.pathname === "/soldas" ? "welds" : "monitor" };
}

async function loadView() {
  state.request?.abort();
  const view = page();
  if (view.type === "monitor") return state.monitor?.atualizar(state.filters);
  const controller = new AbortController();
  state.request = controller;
  const { signal } = controller;
  $("view").setAttribute("aria-busy", "true");
  feedback("feedback");
  try {
    const filters = new URLSearchParams(state.filters);
    const sensor = activeSensor();
    if (view.type === "welds") {
      filters.set("pagina", state.page);
      filters.set("tamanho", state.pageSize);
      const data = await api(`soldas?${filters}`, { signal });
      if (!signal.aborted) drawList(data);
    } else {
      const data = await api(`soldas/${view.weld}?sensor=${sensor.id}`, { signal });
      if (!signal.aborted) await drawDetails(data, sensor, `${view.weld}-${sensor.id}`);
    }
    if (!signal.aborted) $("view").hidden = false;
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 401) {
      showLogin();
      return;
    }
    $("view").hidden = true;
    feedback("feedback", error.message);
  } finally {
    if (!signal.aborted) $("view").setAttribute("aria-busy", "false");
  }
}

function renderPage() {
  const { type, weld } = page();
  clearTimeout(filterTimer);
  state.monitor?.dispose();
  state.monitor = null;
  for (const chart of ["weld-chart", "detail-global-plot", "detail-sequence-plot"]) {
    if ($(chart)?.data) Plotly.purge($(chart));
  }
  $("view").hidden = false;
  $("view").setAttribute("aria-busy", "false");
  $("view").replaceChildren($(type).content.cloneNode(true));
  $("filters").hidden = type === "detail";
  $("principal").classList.toggle("monitor-mode", type === "monitor");
  $("apply-filters").hidden = type === "monitor";
  $("all-dates").hidden = type !== "monitor";
  $("nav-overview").removeAttribute("aria-current");
  $("nav-welds").removeAttribute("aria-current");
  $(type === "monitor" ? "nav-overview" : "nav-welds").setAttribute("aria-current", "page");
  $("page-action").hidden = type !== "detail";
  $("monitor-priority").hidden = true;

  if (type === "monitor") {
    $("page-title").textContent = "Monitor de soldagem";
    $("page-subtitle").textContent = "Consultando histórico…";
    state.monitor = criarMonitor(state.catalog.sensores, showLogin, navigate);
  } else if (type === "welds") {
    $("page-title").textContent = "Histórico de soldas";
    $("page-subtitle").textContent = "Abra um registro para consultar a curva e todos os trechos.";
    $("prev-page").addEventListener("click", () => { state.page -= 1; loadView(); });
    $("next-page").addEventListener("click", () => { state.page += 1; loadView(); });
    $("weld-search").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("weld-number");
      const id = Number(input.value.trim());
      if (Number.isSafeInteger(id) && id > 0) {
        navigate(`/soldas/${id}`);
      } else {
        feedback("feedback", "Informe um número de solda válido.");
        input.focus();
      }
    });
  } else {
    $("page-title").textContent = `Solda #${weld}`;
    $("page-subtitle").textContent = "";
    renderSensors("detail-sensors");
  }
  loadView();
}

function navigate(path) {
  if (path === "/") {
    location.assign("/");
    return;
  }
  if (path !== location.pathname) history.pushState({}, "", path);
  if (state.catalog && !$("workspace").hidden) renderPage();
  document.getElementById("principal").focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function showLogin() {
  state.request?.abort();
  clearTimeout(filterTimer);
  state.monitor?.dispose();
  state.monitor = null;
  $("startup").hidden = true;
  $("workspace").hidden = true;
  $("view").replaceChildren();
  $("logout").hidden = true;
  document.querySelector(".menu").hidden = true;
  document.querySelector(".base-state").hidden = true;
  $("login").hidden = false;
  $("login-form").elements.senha.focus();
}

async function start(session) {
  state.catalog = await api("catalogo");
  if (!state.catalog.sensores.length) throw new Error("Nenhum sensor está habilitado.");
  if (!activeSensor()) state.sensor = state.catalog.sensores[0].id;
  initialFilters();
  $("base-period").textContent = `Base até ${showDate(state.catalog.fim)}`;
  $("startup").hidden = true;
  $("login").hidden = true;
  $("workspace").hidden = false;
  $("logout").hidden = !session.senha_configurada;
  document.querySelector(".menu").hidden = false;
  document.querySelector(".base-state").hidden = false;
  renderPage();
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-nav]");
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  navigate(new URL(link.href).pathname);
});
window.addEventListener("popstate", () => {
  if (state.catalog && !$("workspace").hidden) renderPage();
});
$("recipe").addEventListener("change", refreshMaterialOptions);
function aplicarFiltros() {
  if ($("start").value && $("end").value && $("start").value > $("end").value) {
    feedback("feedback", "A data inicial deve vir antes da data final.");
    return;
  }
  if (!$("filters").reportValidity()) return;
  setFilters();
  loadView();
}
$("filters").addEventListener("submit", (event) => {
  event.preventDefault();
  clearTimeout(filterTimer);
  aplicarFiltros();
});
$("filters").addEventListener("change", () => {
  if (page().type !== "monitor") return;
  clearTimeout(filterTimer);
  filterTimer = setTimeout(aplicarFiltros, 120);
});
$("all-dates").addEventListener("click", () => {
  const receita = state.catalog.receitas.find(item => String(item.id) === $("recipe").value);
  $("start").value = receita?.inicio ?? state.catalog.inicio;
  $("end").value = receita?.fim ?? state.catalog.fim;
  clearTimeout(filterTimer);
  aplicarFiltros();
});
$("more-filters").addEventListener("click", (event) => {
  event.currentTarget.setAttribute("aria-expanded", String($("filters").classList.toggle("filters-open")));
});
$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  feedback("login-error");
  try {
    await api("sessao", { method: "POST", body: JSON.stringify({ senha: form.elements.senha.value }) });
    form.reset();
    await start({ senha_configurada: true });
  } catch (error) {
    feedback("login-error", error.message);
  } finally {
    button.disabled = false;
  }
});
$("logout").addEventListener("click", async () => {
  try {
    await api("sessao", { method: "DELETE" });
    showLogin();
  } catch (error) {
    feedback("feedback", error.message);
  }
});

try {
  const session = await api("sessao");
  if (session.autorizado) await start(session);
  else showLogin();
} catch (error) {
  $("startup").classList.add("error");
  $("startup").textContent = error.message;
}
