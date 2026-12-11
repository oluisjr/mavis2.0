import { componentHealth } from "./operator-insights.js?v=655cb6b60bc3";
const config = { responsive: true, displaylogo: false, displayModeBar: false };
const number = (value) =>
  new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 }).format(value);
function layout(unit, extra = {}) {
  return {
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: "Inter, Segoe UI, sans-serif", size: 11, color: "#506b78" },
    margin: { l: 45, r: 15, t: 14, b: 38 },
    separators: ",.",
    xaxis: { gridcolor: "#e0e9eb", zeroline: false, automargin: true },
    yaxis: {
      title: { text: unit, font: { size: 10 } },
      gridcolor: "#e0e9eb",
      zeroline: false,
      automargin: true,
    },
    showlegend: false,
    hovermode: "closest",
    ...extra,
  };
}
export async function drawComparisons(panel, sensor, sensors, period) {
  const item = panel.indicadores[sensor.id];
  const condition = componentHealth(item, sensor);
  const values = item.medias_comparaveis;
  const ids = item.soldas_comparaveis ?? values.map((_, index) => index + 1);
  const x = values.map((_, index) => index + 1);
  const mean = item.tendencia_media;
  const sequenceLayout = layout(sensor.unidade, {
    uirevision: `${panel.selecionada.id}-${sensor.id}`,
    xaxis: {
      title: { text: "Sequência de soldas parecidas", font: { size: 11 } },
      dtick: Math.max(1, Math.floor(values.length / 6)),
      gridcolor: "#e0e9eb",
    },
    margin: { l: 55, r: 22, t: 25, b: 45 },
    shapes: mean
      ? [
          {
            type: "rect",
            xref: "x",
            yref: "paper",
            x0: 0.6,
            x1: mean.por_grupo + 0.4,
            y0: 0,
            y1: 1,
            fillcolor: "#dce9ec",
            opacity: 0.55,
            line: { width: 0 },
            layer: "below",
          },
          {
            type: "rect",
            xref: "x",
            yref: "paper",
            x0: values.length - mean.por_grupo + 0.6,
            x1: values.length + 0.4,
            y0: 0,
            y1: 1,
            fillcolor: "#cce9dd",
            opacity: 0.5,
            line: { width: 0 },
            layer: "below",
          },
        ]
      : [],
    annotations: mean
      ? [
          {
            x: (mean.por_grupo + 1) / 2,
            y: 1.07,
            xref: "x",
            yref: "paper",
            text: "Grupo inicial",
            showarrow: false,
            font: { size: 10, color: "#6f8a97" },
          },
          {
            x: values.length - (mean.por_grupo - 1) / 2,
            y: 1.07,
            xref: "x",
            yref: "paper",
            text: "Grupo final",
            showarrow: false,
            font: { size: 10, color: "#458473" },
          },
        ]
      : [],
  });
  const series = [
    {
      type: "scatter",
      mode: "lines+markers",
      x,
      y: values,
      customdata: ids,
      line: { color: condition.color, width: 2.2 },
      marker: { size: 5, color: condition.color },
      hovertemplate: `Solda #%{customdata}<br>Média %{y:.3f} ${sensor.unidade}<extra></extra>`,
    },
  ];
  const comparison = document.getElementById("comparison-chart");
  if (mean) {
    comparison.hidden = false;
    await Plotly.react(
      comparison,
      [
        {
          type: "bar",
          x: ["Grupo inicial", "Grupo final"],
          y: [mean.inicial, mean.final],
          text: [mean.inicial, mean.final].map((v) => number(v)),
          textposition: "outside",
          cliponaxis: false,
          marker: { color: ["#90b2c2", condition.color] },
          width: 0.5,
          hovertemplate: `%{x}<br>Média %{y:.3f} ${sensor.unidade}<extra></extra>`,
        },
      ],
      layout(sensor.unidade, {
        yaxis: {
          title: { text: sensor.unidade },
          rangemode: "tozero",
          gridcolor: "#e0e9eb",
        },
        margin: { l: 45, r: 12, t: 24, b: 30 },
      }),
      config,
    );
  } else {
    Plotly.purge(comparison);
    comparison.hidden = true;
  }
  const outliers = sensors.map((s) => panel.indicadores[s.id]);
  const ratios = outliers.map((i) =>
    i.comparaveis ? (i.fora / i.comparaveis) * 100 : null,
  );
  await Promise.all([
    Plotly.react(
      document.getElementById("sequence-chart"),
      series,
      sequenceLayout,
      config,
    ),
    Plotly.react(
      document.getElementById("outlier-chart"),
      [
        {
          type: "bar",
          orientation: "h",
          y: sensors.map((s) => s.nome),
          x: ratios,
          customdata: outliers.map((i) => [i.fora, i.comparaveis]),
          marker: {
            color: sensors.map(
              (s) => componentHealth(panel.indicadores[s.id], s).color,
            ),
          },
          text: ratios.map((v) =>
            v == null ? "Sem referência" : `${number(v)}%`,
          ),
          textposition: "outside",
          cliponaxis: false,
          hovertemplate:
            "%{y}<br>%{customdata[0]} de %{customdata[1]} pontos<br>%{x:.2f}% fora da faixa<extra></extra>",
        },
      ],
      layout("", {
        margin: { l: 15, r: 60, t: 20, b: 32 },
        xaxis: {
          title: { text: "Leituras fora do padrão (%)", font: { size: 10 } },
          range: [
            0,
            Math.min(120, Math.max(...ratios.map((v) => v ?? 0), 5) * 1.4),
          ],
          gridcolor: "#e0e9eb",
        },
        yaxis: { autorange: "reversed", automargin: true },
      }),
      config,
    ),
    drawOscillation(item, sensor, period),
  ]);
}
export function drawOscillation(item, sensor, period) {
  const series = item.graficos[period];
  return Plotly.react(
    document.getElementById("daily-chart"),
    [
      {
        type: "scatter",
        mode: "lines+markers",
        x: series.map((p) => p.inicio),
        y: series.map((p) => p.p90),
        connectgaps: false,
        name: "Variação típica",
        line: { color: "#458f9a", width: 1.7 },
        marker: { size: 3 },
        hovertemplate: `%{x}<br>Variação típica %{y:.3f} ${sensor.unidade}<extra></extra>`,
      },
      {
        type: "scatter",
        mode: "markers",
        x: series.map((p) => p.inicio),
        y: series.map((p) => p.pico),
        customdata: series.map((p) => p.solda_pico),
        name: "Maior pico",
        marker: { color: "#c78b5b", size: 5, symbol: "diamond-open" },
        hovertemplate: `%{x}<br>Maior pico %{y:.3f} ${sensor.unidade}<br>Solda #%{customdata}<extra></extra>`,
      },
    ],
    layout(sensor.unidade, {
      xaxis: {
        type: "date",
        tickformat:
          period === "ano" ? "%Y" : period === "mes" ? "%m/%y" : "%d/%m/%y",
        nticks: 4,
        showgrid: false,
      },
      yaxis: { rangemode: "tozero", gridcolor: "#e0e9eb" },
    }),
    config,
  );
}
