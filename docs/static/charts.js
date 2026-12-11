// A interface entrega ao Plotly os pontos e percentis calculados pela API.
const config = {
  responsive: true,
  displaylogo: false,
  displayModeBar: true,
  modeBarButtonsToRemove: ["lasso2d", "select2d", "zoomIn2d", "zoomOut2d", "autoScale2d"],
  toImageButtonOptions: { format: "png", filename: "mavis-curva", scale: 2 },
};
const compactConfig = { ...config, displayModeBar: false, doubleClick: "reset" };

function faixa(x, inferior, superior, cor) {
  const xs = [];
  const ys = [];
  // Cada trecho é um polígono independente, inclusive quando há lacunas longas.
  let inicio = 0;
  for (let fim = 0; fim <= x.length; fim += 1) {
    if (inferior[fim] != null && superior[fim] != null) continue;
    if (inicio < fim) {
      const trecho = x.slice(inicio, fim);
      xs.push(...trecho, ...trecho.slice().reverse(), trecho[0], null);
      ys.push(...inferior.slice(inicio, fim), ...superior.slice(inicio, fim).reverse(), inferior[inicio], null);
    }
    inicio = fim + 1;
  }
  return {
    x: xs, y: ys, type: "scatter", mode: "lines", fill: "toself", connectgaps: false,
    line: { color: `${cor}44`, width: 1, simplify: false }, fillcolor: `${cor}22`,
    name: "Faixa P05–P95", hoverinfo: "skip",
  };
}

function layout(sensor, chave, tipo, compacto) {
  return {
    uirevision: chave,
    separators: ",.",
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: "Inter, Segoe UI Variable Text, Segoe UI, sans-serif", size: compacto ? 10 : 12, color: "#435c6c" },
    margin: compacto ? { t: 3, r: 9, b: 19, l: 31 } : { t: 36, r: 15, b: 68, l: 52 },
    dragmode: "zoom",
    hovermode: "x",
    xaxis: {
      type: tipo, gridcolor: "#edf1f5", showspikes: true, spikemode: "across",
      spikedash: "dot", spikecolor: "#7892a9", spikethickness: 1, automargin: true,
      ...(compacto ? { nticks: tipo === "date" ? 4 : 5 } : {}),
      ...(tipo === "date" ? {
        tickformat: compacto ? "%m/%y" : "%d/%m/%y", hoverformat: "%d/%m/%Y",
      } : { tickformat: "d" }),
    },
    yaxis: {
      ...(compacto ? { nticks: 4 } : { title: { text: sensor.unidade, standoff: 8 } }),
      gridcolor: "#e8eef4", automargin: true, zeroline: false,
    },
    showlegend: !compacto,
    legend: { orientation: "h", x: 0, y: -.18, font: { size: 12 } },
  };
}

export function tendencia(grafico, serie, sensor, chave, compacto = false) {
  const x = serie.map(item => item.inicio);
  const traces = [faixa(x, serie.map(item => item.p05), serie.map(item => item.p95), sensor.cor)];
  traces.push({
    x, y: serie.map(item => item.mediana), type: "scatter", mode: "lines+markers", name: "Mediana",
    line: { color: sensor.cor, width: compacto ? 1.65 : 2.3, simplify: false },
    marker: { size: compacto ? 3 : 4, color: sensor.cor },
    customdata: serie.map(item => [item.p05, item.p95, item.validas]),
    hovertemplate: `Mediana %{y:.3f} ${sensor.unidade}<br>P05 %{customdata[0]:.3f} · P95 %{customdata[1]:.3f}<br>%{customdata[2]} soldas válidas<extra></extra>`,
  });
  const estilo = layout(sensor, chave, "date", compacto);
  if (compacto && x.length > 1) {
    estilo.xaxis.range = [x[0], x.at(-1)];
    if (Date.parse(x.at(-1)) - Date.parse(x[0]) < 60 * 86400000) estilo.xaxis.tickformat = "%d/%m";
  }
  return Plotly.react(grafico, traces, estilo, compacto ? compactConfig : config);
}

export function perfil(grafico, curva, sensor, chave, compacto = false, { marcarDesvios = true } = {}) {
  const x = curva.map(item => item.ponto);
  const traces = curva.some(item => item.mediana !== null)
    ? [faixa(x, curva.map(item => item.p05), curva.map(item => item.p95), sensor.cor)]
    : [];
  if (traces.length) {
    traces.push({
      x, y: curva.map(item => item.mediana), type: "scatter", mode: "lines",
      name: "Mediana histórica", line: { color: "#6b839a", width: 1.5, dash: "dot" },
      hovertemplate: `Referência %{y:.3f} ${sensor.unidade}<extra></extra>`,
    });
  }
  traces.push({
    x, y: curva.map(item => item.valor), type: "scatter", mode: "lines", name: "Solda selecionada",
    line: { color: sensor.cor, width: compacto ? 1.8 : 2.3, simplify: false },
    hovertemplate: `Ponto %{x:d} · %{y:.3f} ${sensor.unidade}<extra></extra>`,
  });
  const fora = curva.filter(item => item.valor != null && item.p05 != null && item.p95 != null &&
    (item.valor < item.p05 || item.valor > item.p95));
  if (fora.length && marcarDesvios) {
    traces.push({
      x: fora.map(item => item.ponto), y: fora.map(item => item.valor),
      type: "scatter", mode: "markers", name: "Fora da faixa",
      marker: { size: compacto ? 3.5 : 5, color: "#ad5217" }, hoverinfo: "skip",
    });
  }
  const estilo = layout(sensor, chave, "linear", compacto);
  if (compacto && x.length > 1) estilo.xaxis.range = [x[0], x.at(-1)];
  return Plotly.react(grafico, traces, estilo, compacto ? compactConfig : config);
}

export function ampliarTrecho(grafico, trecho, ultimoPonto) {
  const margem = Math.max(4, Math.ceil(trecho.pontos / 4));
  return Plotly.relayout(grafico, {
    "xaxis.range": [Math.max(1, trecho.inicio - margem), Math.min(ultimoPonto, trecho.fim + margem)],
    "yaxis.autorange": true,
  });
}
import { showTime } from "./ui.js?v=bd26b8a2a8ce";


export function sequencia(grafico, serie, sensor, chave) {
  const x = serie.map((_, i) => i + 1);
  const estilo = layout(sensor, chave, "linear", true);
  estilo.xaxis.range = [1, x.at(-1)];
  estilo.xaxis.dtick = Math.max(1, Math.ceil(x.length / 4));
  const traces = [{
    x, y: serie.map(item => item.mediana),
    type: "scatter", mode: "lines+markers",
    line: { color: sensor.cor, width: 1.7, simplify: false },
    marker: {
      color: serie.map(item => item.selecionada ? "#132b3d" : sensor.cor),
      size: serie.map(item => item.selecionada ? 8 : 3.5),
    },
    customdata: serie.map(item => [item.id, showTime(item.datahora)]),
    hovertemplate: `Solda #%{customdata[0]}<br>%{customdata[1]}<br>%{y:.3f} ${sensor.unidade}<extra></extra>`,
  }];
  return Plotly.react(grafico, traces, estilo, compactConfig);
}

const PERIODOS_MONITOR = [["solda", "Por solda"], ["dia", "Diário"], ["mes", "Mensal"], ["ano", "Anual"]];

export function painelPeriodos(grafico, series, sensor, chave, colunas) {
  const estilo = layout(sensor, chave, "linear", true);
  const linhas = 4 / colunas;
  estilo.margin = { t: 0, r: 0, b: 1, l: 0 };
  estilo.annotations = [];
  estilo.shapes = [];
  estilo.hovermode = "closest";
  const fonteEixo = { size: grafico.clientWidth < 460 ? 9 : 10 };
  const traces = [];
  for (const [i, [periodo, titulo]] of PERIODOS_MONITOR.entries()) {
    const coluna = i % colunas;
    const base = 1 - (Math.floor(i / colunas) + 1) / linhas;
    const limites = colunas === 4 ? [0, .36, .585, .8, 1] : [0, .5, 1];
    const inicio = limites[coluna];
    const fim = limites[coluna + 1];
    const margem = colunas === 4 ? .031 : .077;
    const xDomain = [inicio + margem, fim - (colunas === 4 ? .028 : .070)];
    const eixo = i ? String(i + 1) : "";
    const xref = `x${eixo}`;
    const yref = `y${eixo}`;
    const soldas = periodo === "solda";
    const serie = series[periodo];
    const x = serie.map(item => soldas ? item.ponto : item.inicio);
    const y = serie.map(item => soldas ? item.valor : item.p90);
    const validos = y.filter(valor => valor != null).length;
    const periodoLongo = periodo === "dia" && x.length > 90;
    if (coluna > 0) {
      estilo.shapes.push({
        type: "line", xref: "paper", yref: "paper", layer: "below",
        x0: inicio, x1: inicio, y0: base + .08 / linhas, y1: base + .97 / linhas,
        line: { color: "#e6edf1", width: 1 },
      });
    }
    estilo.annotations.push({
      x: xDomain[0], y: base + .99 / linhas, xref: "paper", yref: "paper",
      text: `<b>${titulo}</b>`, showarrow: false, xanchor: "left", yanchor: "top",
      font: { size: 12, color: "#2c4759" },
    });
    estilo[`xaxis${eixo}`] = {
      domain: xDomain, anchor: yref, type: soldas ? "linear" : "date",
      visible: validos > 0, showgrid: false, nticks: 4, tickfont: fonteEixo,
      tickformat: { solda: "d", dia: periodoLongo ? "%m/%y" : "%d/%m", mes: "%m/%y", ano: "%Y" }[periodo],
      hoverformat: soldas ? "d" : "%d/%m/%Y",
      ...(x.length > 1 ? { range: [x[0], x.at(-1)] } : {}),
    };
    estilo[`yaxis${eixo}`] = {
      anchor: xref, domain: [base + .17 / linhas, base + .75 / linhas],
      visible: validos > 0, gridcolor: "#e6edf1", zeroline: false, nticks: 4, tickfont: fonteEixo,
      rangemode: soldas ? "normal" : "nonnegative",
    };
    if (!validos) {
      estilo.annotations.push({
        x: (inicio + fim) / 2, y: base + .43 / linhas, xref: "paper", yref: "paper",
        text: "Sem leituras", showarrow: false, font: { size: 11, color: "#6a7f93" },
      });
      continue;
    }
    if (soldas && serie.some(item => item.mediana != null)) {
      traces.push({ ...faixa(x, serie.map(item => item.p05), serie.map(item => item.p95), sensor.cor),
        xaxis: xref, yaxis: yref });
    }
    traces.push({
      x, y, xaxis: xref, yaxis: yref, meta: periodo,
      type: "scatter", mode: soldas ? "lines" : "lines+markers",
      line: { color: sensor.cor, width: periodo === "dia" ? 1.15 : 1.8, simplify: false },
      marker: { size: periodo === "dia" && validos > 2 ? 1.6 : 3.5, color: sensor.cor },
      customdata: soldas ? serie.map(item => [item.p05, item.p95])
        : serie.map(item => [item.validas]),
      hovertemplate: soldas
        ? `Ponto %{x:d} · %{y:.3f} ${sensor.unidade}<extra></extra>`
        : `%{x}<br>P90 da oscilação %{y:.3f} ${sensor.unidade}<br>%{customdata[0]} soldas<extra></extra>`,
    });
    if (soldas) {
      const fora = serie.filter(item => item.valor != null && item.p05 != null && item.p95 != null &&
        (item.valor < item.p05 || item.valor > item.p95));
      if (fora.length) traces.push({
        x: fora.map(item => item.ponto), y: fora.map(item => item.valor), xaxis: xref, yaxis: yref,
        type: "scatter", mode: "markers", marker: { color: "#a14b23", size: 3 }, hoverinfo: "skip",
      });
    } else {
      const eixoPico = String(i + 4);
      estilo[`yaxis${eixoPico}`] = {
        overlaying: yref, anchor: xref, side: "right", showgrid: false,
        rangemode: "nonnegative", zeroline: false, nticks: 3, tickfont: { ...fonteEixo, color: "#944320" },
      };
      traces.push({
        x, y: serie.map(item => item.pico), xaxis: xref, yaxis: `y${eixoPico}`, meta: "pico",
        type: "scatter", mode: "markers",
        marker: { symbol: "diamond-open", color: "#a14b23", size: periodo === "dia" ? 2.7 : 4.6 },
        opacity: periodo === "dia" ? .4 : .8,
        customdata: serie.map(item => item.solda_pico),
        hovertemplate: `%{x}<br>Maior pico %{y:.3f} ${sensor.unidade}<br>Solda #%{customdata}<extra></extra>`,
      });
    }
  }
  return Plotly.react(grafico, traces, estilo, compactConfig);
}

const configMapa = { ...config, displayModeBar: "hover" };
const config3D = { ...configMapa, modeBarButtons: [["resetCameraDefault3d", "toImage"]] };

function eixoSoldas2D(soldas) {
  const ultimo = soldas.length - 1;
  const passo = Math.max(1, Math.ceil(ultimo / 5));
  return {
    type: "category", automargin: true,
    tickvals: soldas.filter((_, i) => i % passo === 0 || i === ultimo),
  };
}

function matrizCurvas(curvas, campo) {
  const pontos = [...new Set(curvas.flatMap(curva => curva.pontos))].sort((a, b) => a - b);
  const valores = curvas.map(curva => {
    const porPonto = new Map(curva.pontos.map((ponto, i) => [ponto, curva[campo][i]]));
    return pontos.map(ponto => porPonto.get(ponto) ?? null);
  });
  return { pontos, valores };
}

function relevoMapa(grafico, ids, x, z, sensor, estilo, tridimensional, desvios) {
  const limite = z.flat().reduce((maior, valor) => Math.max(maior, Math.abs(valor ?? 0)), .001);
  const inicio = desvios ? -limite : 0;
  const cores = desvios
    ? [[0, "#24538d"], [.26, "#6ca6c9"], [.5, "#c7d4dc"], [.74, "#d69b6c"], [1, "#a44f2c"]]
    : [[0, "#ebf2f3"], [.24, "#87c6ba"], [.52, "#257d76"], [.78, "#e6ab50"], [1, "#a04428"]];
  const legenda = { title: { text: desvios ? `Δ ${sensor.unidade}` : sensor.unidade }, thickness: 10, len: .66, nticks: 5 };
  const leitura = `${desvios ? "Desvio %{z:+.3f}" : "Oscilação %{z:.3f}"} ${sensor.unidade}<extra></extra>`;
  if (!tridimensional) {
    const soldas = ids.map(id => `#${id}`);
    return Plotly.react(grafico, [{
      type: "heatmap", x, y: soldas, z, hoverongaps: false,
      colorscale: cores, zmin: inicio, zmax: limite, colorbar: legenda,
      hovertemplate: `Solda %{y}<br>Ponto %{x:d}<br>${leitura}`,
    }], {
      ...estilo,
      xaxis: { title: { text: "Ponto", font: { size: 11 } } },
      yaxis: eixoSoldas2D(soldas),
    }, configMapa);
  }

  const y = ids.map((_, indice) => indice + 1);
  const marcas = [...new Set([1, Math.ceil(y.length / 2), y.length])];
  const aspecto = grafico.clientWidth < 420 ? { x: 1.55, y: 1, z: .78 } : { x: 2.05, y: 1.1, z: .82 };
  const traces = [{
    type: "surface", x, y, z, connectgaps: false,
    colorscale: cores, cmin: inicio, cmax: limite, colorbar: legenda,
    lighting: { ambient: .72, diffuse: .68, specular: .18, roughness: .62 },
    lightposition: { x: 120, y: -90, z: 180 },
    contours: {
      x: { show: true, color: "rgba(255,255,255,.26)", width: 1 },
      y: { show: true, color: "rgba(255,255,255,.3)", width: 1 },
    },
    customdata: ids.map(id => x.map(() => id)),
    hovertemplate: `Solda #%{customdata}<br>Ponto %{x:d}<br>${leitura}`,
  }, {
    type: "scatter3d", mode: "lines", x, y: x.map(() => y.at(-1)), z: z.at(-1),
    line: { color: "#267c70", width: 3 }, hoverinfo: "skip", connectgaps: false,
  }];
  return Plotly.react(grafico, traces, {
    ...estilo, margin: { t: 3, r: 26, b: 3, l: 2 },
    scene: {
      xaxis: { title: { text: "Ponto no ciclo", font: { size: 11 } }, backgroundcolor: "rgba(238,245,247,.45)", gridcolor: "#d3e0e5", showbackground: true },
      yaxis: { title: { text: "Solda", font: { size: 11 } }, tickvals: marcas,
        ticktext: marcas.map(n => `#${ids[n - 1]}`), tickfont: { size: 9 },
        backgroundcolor: "rgba(238,245,247,.45)", gridcolor: "#d3e0e5", showbackground: true },
      zaxis: { title: { text: "" }, range: [inicio * 1.08, limite * 1.08],
        backgroundcolor: "rgba(238,245,247,.45)", gridcolor: "#d3e0e5", showbackground: true, nticks: 5 },
      camera: { eye: { x: 1.05, y: -1.3, z: .9 }, projection: { type: "perspective" } },
      aspectmode: "manual", aspectratio: aspecto,
    },
  }, config3D);
}

function estiloMapa(grafico, revisao) {
  const anterior = grafico.layout?.uirevision;
  if (anterior?.endsWith("3d") && anterior !== revisao) {
    // A cena WebGL anterior ainda pode ter uma leitura selecionada pelo cursor.
    Plotly.purge(grafico);
  }
  return {
    margin: { t: 9, r: 7, b: 38, l: 48 },
    paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
    separators: ",.", uirevision: revisao,
    font: { family: "Inter, Segoe UI, sans-serif", size: 11, color: "#3e566e" },
    showlegend: false,
  };
}

export function mapaCurvas(grafico, resposta, sensor, modo) {
  const { curvas, relevo, selecionada } = resposta;
  const estilo = estiloMapa(grafico, `${selecionada}-${sensor.id}-${modo}`);
  if (modo.startsWith("desvios")) {
    return relevoMapa(grafico, relevo.curvas.map(curva => curva.id), relevo.pontos,
      relevo.curvas.map(curva => curva.desvios), sensor, estilo, modo === "desvios3d", true);
  }
  if (modo === "2d") {
    const soldas = curvas.map(curva => `#${curva.id}`);
    const { pontos, valores } = matrizCurvas(curvas, "valores");
    return Plotly.react(grafico, [{
      type: "heatmap", x: pontos, y: soldas, z: valores, hoverongaps: false,
      colorscale: [[0, "#ecf3fb"], [.45, "#5c9cad"], [1, "#123c5b"]],
      colorbar: { title: { text: sensor.unidade }, thickness: 12 },
      hovertemplate: `Solda %{y}<br>Ponto %{x:d}<br>%{z:.3f} ${sensor.unidade}<extra></extra>`,
    }], {
      ...estilo,
      xaxis: { title: { text: "Ponto", font: { size: 11 } } },
      yaxis: eixoSoldas2D(soldas),
    }, configMapa);
  }
  const traces = curvas.map((curva, i) => ({
    type: "scatter3d", mode: "lines", name: `Solda #${curva.id}`,
    x: curva.pontos, y: curva.pontos.map(() => i + 1), z: curva.valores,
    line: { color: curva.id === resposta.selecionada ? "#167e71" : "#577694",
      width: curva.id === resposta.selecionada ? 5 : 2 },
    opacity: curva.id === resposta.selecionada ? 1 : .58,
    hovertemplate: `#${curva.id} · ${showTime(curva.datahora)}<br>Ponto %{x:d}<br>%{z:.3f} ${sensor.unidade}<extra></extra>`,
  }));
  const aspecto = grafico.clientWidth < 420 ? { x: 1.36, y: .78, z: .59 } : { x: 1.57, y: .91, z: .66 };
  return Plotly.react(grafico, traces, {
    ...estilo, margin: { t: 0, r: 0, b: 0, l: 0 },
    scene: {
      xaxis: { title: { text: "Ponto" }, backgroundcolor: "#eef3f7", showbackground: true },
      yaxis: { title: { text: "Sequência" }, backgroundcolor: "#f4f6f9", showbackground: true, nticks: 5 },
      zaxis: { title: { text: sensor.unidade }, backgroundcolor: "#e9eff5", showbackground: true },
      camera: { eye: { x: 1.4, y: -1.69, z: 1.06 }, projection: { type: "orthographic" } },
      aspectmode: "manual", aspectratio: aspecto,
    },
  }, config3D);
}

export function mapaOscilacoes(grafico, resposta, sensor, tridimensional) {
  const { curvas, selecionada } = resposta;
  const { pontos, valores } = matrizCurvas(curvas, "oscilacoes");
  const temFace = valores.some((linha, i) => i > 0 && linha.some((valor, j) =>
    j > 0 && valor != null && linha[j - 1] != null && valores[i - 1][j] != null && valores[i - 1][j - 1] != null));
  const temRelevo = tridimensional && temFace;
  const estilo = estiloMapa(grafico, `${selecionada}-${sensor.id}-oscilacoes${temRelevo ? "3d" : "2d"}`);
  return relevoMapa(grafico, curvas.map(curva => curva.id), pontos, valores, sensor, estilo, temRelevo, false);
}

export function prepararTrajetoria(eixos, indicadores) {
  if (eixos.length !== 3 || !indicadores) return null;
  const porPonto = eixos.map(sensor => new Map(indicadores[sensor.id].graficos.solda.map(leitura => [leitura.ponto, leitura])));
  const pontos = [...porPonto[0].keys()];
  const serie = campo => {
    const valores = porPonto.map(curva => pontos.map(ponto => curva.get(ponto)?.[campo] ?? null));
    const completas = pontos.map((_, i) => valores.every(eixo => eixo[i] != null));
    return {
      quantidade: completas.filter(Boolean).length,
      valores: valores.map(eixo => eixo.map((valor, i) => completas[i] ? valor : null)),
    };
  };
  const solda = serie("valor");
  if (solda.quantidade < 2) return null;
  const historico = serie("mediana");
  return { pontos, solda, historico: historico.quantidade >= 2 ? historico.valores : null };
}

export function mapaTrajetoria(grafico, trajetoria, eixos, numero, tridimensional) {
  const estilo = estiloMapa(grafico, `${numero}-trajetoria${tridimensional ? "3d" : "2d"}`);
  const { pontos, solda, historico } = trajetoria;
  const nomes = eixos.map(sensor => `${sensor.nome} (${sensor.unidade})`);
  const coordenadas = ([x, y, z]) => tridimensional ? { x, y, z } : { x, y };
  const tipo = tridimensional ? "scatter3d" : "scatter";
  const traces = [];
  if (historico) {
    traces.push({
      ...coordenadas(historico), type: tipo, mode: "lines", connectgaps: false,
      line: { color: "#8396a6", width: tridimensional ? 3 : 1.5, dash: "dot" }, hoverinfo: "skip",
    });
  }
  traces.push({
    ...coordenadas(solda.valores), type: tipo, mode: "lines+markers", connectgaps: false,
    line: { color: "#08766b", width: tridimensional ? 4 : 1.6 },
    marker: tridimensional ? { color: "#08766b", size: 2.3, opacity: .82 } : {
      color: solda.valores[2], colorscale: [[0, "#317f91"], [1, "#d59242"]], size: 5, showscale: true,
      colorbar: { title: { text: eixos[2].unidade }, thickness: 10, len: .65 },
    },
    customdata: pontos.map((ponto, i) => [ponto, solda.valores[2][i]]),
    hovertemplate: `Ponto %{customdata[0]}<br>${eixos[0].nome} %{x:.3f} ${eixos[0].unidade}<br>${eixos[1].nome} %{y:.3f} ${eixos[1].unidade}<br>${eixos[2].nome} %{customdata[1]:.3f} ${eixos[2].unidade}<extra></extra>`,
  });
  if (!tridimensional) {
    return Plotly.react(grafico, traces, {
      ...estilo, margin: { t: 14, b: 48, l: 59, r: 37 },
      xaxis: { title: { text: nomes[0] }, automargin: true, nticks: 5 },
      yaxis: { title: { text: nomes[1] }, automargin: true, nticks: 5 },
    }, configMapa);
  }
  const eixo = texto => ({ title: { text: texto, font: { size: 10 } }, nticks: 4,
    tickfont: { size: 9 }, backgroundcolor: "#edf3f5", showbackground: true });
  const aspecto = grafico.clientWidth < 420 ? { x: .92, y: .8, z: .62 } : { x: 1.18, y: 1, z: .75 };
  return Plotly.react(grafico, traces, {
    ...estilo, margin: { t: 1, r: 3, b: 1, l: 3 },
    scene: {
      xaxis: eixo(nomes[0]), yaxis: eixo(nomes[1]), zaxis: eixo(nomes[2]),
      camera: { eye: { x: 1.45, y: -1.5, z: .94 }, projection: { type: "orthographic" } },
      aspectmode: "manual", aspectratio: aspecto,
    },
  }, config3D);
}
