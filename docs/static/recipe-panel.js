import { $, element, fmt, count, showTime, tableRow } from "./ui.js?v=bd26b8a2a8ce";
import { recipeReading, toneForScore } from "./operator-insights.js?v=bd26b8a2a8ce";
const plotConfig = {
  responsive: true,
  displayModeBar: false,
  displaylogo: false,
};
const layout = {
  paper_bgcolor: "rgba(0,0,0,0)",
  plot_bgcolor: "rgba(0,0,0,0)",
  font: { family: "Inter, Segoe UI, sans-serif", size: 10, color: "#506b78" },
  margin: { l: 55, r: 15, t: 18, b: 35 },
  separators: ",.",
  showlegend: false,
  xaxis: { gridcolor: "#e0e9eb", automargin: true },
  yaxis: { gridcolor: "#e0e9eb", automargin: true },
};
export async function drawRecipe(report, sensorId) {
  $("recipe-analysis").hidden = !report;
  if (!report) return;
  $("recipe-analysis-scope").textContent =
    `${count(report.total)} soldas · ${count(report.contexts)} do mesmo tipo · até ${showTime(report.origin)}`;
  const table = element("table", "recipe-stats"),
    head = element("thead"),
    header = element("tr");
  for (const label of [
    "Sensor",
    "Média da receita",
    "Mesmo tipo de solda",
    "Variação (%)",
  ])
    header.append(element("th", null, label));
  head.append(header);
  table.append(head);
  const body = element("tbody");
  for (const s of report.sensors)
    body.append(
      tableRow(
        `${s.nome} (${s.unidade})`,
        fmt(s.recipeMean),
        fmt(s.mean),
        s.cv == null ? "—" : `${fmt(s.cv)}%`,
      ),
    );
  table.append(body);
  $("recipe-table").replaceChildren(table);
  const eligible = report.sensors.filter((s) => s.pct != null),
    selected = report.sensors.find((s) => s.id === sensorId);
  $("control-title").textContent =
    `Sinal ao longo das soldas · ${selected.nome} (${selected.unidade})`;
  $("recipe-reading").textContent = recipeReading(selected);
  $("recipe-metrics").textContent =
    `${selected.text} EWMA: ${selected.ewmaAlert ? "fora da faixa" : "sem aviso"}; CUSUM: ${selected.cusumAlert ? "limite excedido" : "sem aviso"}. A média da receita inclui tipos de solda diferentes; a comparação mantém materiais e dimensões iguais. CV é o desvio padrão dividido pela média. Série offline e contagens preservadas.`;
  $("recipe-control-reading").textContent = selected.series.length
    ? selected.ewmaAlert || selected.cusumAlert
      ? "A mudança se manteve nas últimas soldas. Confira o sensor e o processo."
      : "Sem mudança persistente indicada nesta sequência."
    : "Continue registrando soldas deste tipo para acompanhar a tendência.";
  await Promise.all([
    Plotly.react(
      $("recipe-drift-chart"),
      [
        {
          type: "bar",
          orientation: "h",
          x: eligible.map((s) => s.pct),
          y: eligible.map((s) => s.nome),
          marker: {
            color: eligible.map((s) => {
              const uncertain = !s.ci || (s.ci[0] <= 0 && s.ci[1] >= 0);
              const severity = Math.max(
                0,
                Math.min(1, (Math.abs(s.pct) - 2) / 18),
              );
              const score = uncertain
                ? Math.abs(s.pct) >= 5
                  ? 84
                  : 100
                : Math.round(100 * (1 - severity));
              return toneForScore(score).color;
            }),
          },
          hovertemplate: "%{y}: %{x:.2f}%<extra></extra>",
        },
      ],
      {
        ...structuredClone(layout),
        xaxis: {
          ...layout.xaxis,
          title: {
            text: "Mudança da média (%)",
            font: { size: 10 },
          },
        },
        annotations: eligible.length
          ? []
          : [
              {
                text: "Ainda faltam soldas para comparar",
                showarrow: false,
                xref: "paper",
                yref: "paper",
                x: 0.5,
                y: 0.5,
              },
            ],
      },
      plotConfig,
    ),
    Plotly.react(
      $("recipe-control-chart"),
      selected.series.length
        ? [
            {
              type: "scatter",
              mode: "lines",
              name: "Limite inferior",
              x: selected.series.map((p) => p.index),
              y: selected.series.map((p) => p.low),
              line: { width: 1, color: "#c3d5d8" },
              hoverinfo: "skip",
            },
            {
              type: "scatter",
              mode: "lines",
              name: "Limite superior",
              x: selected.series.map((p) => p.index),
              y: selected.series.map((p) => p.high),
              fill: "tonexty",
              fillcolor: "rgba(116,170,169,.12)",
              line: { width: 1, color: "#c3d5d8" },
              hoverinfo: "skip",
            },
            {
              type: "scatter",
              mode: "lines+markers",
              name: "Média por solda",
              x: selected.series.map((p) => p.index),
              y: selected.series.map((p) => p.value),
              line: { width: 1, color: "#95acb4" },
              marker: { size: 3 },
            },
            {
              type: "scatter",
              mode: "lines",
              name: "Tendência",
              x: selected.series.map((p) => p.index),
              y: selected.series.map((p) => p.ewma),
              line: { width: 2, color: "#17866d" },
            },
          ]
        : [],
      {
        ...structuredClone(layout),
        yaxis: { ...layout.yaxis, type: "linear", tickformat: ".3~f" },
        showlegend: true,
        legend: { orientation: "h", y: 1.25, font: { size: 9 } },
        margin: { ...layout.margin, t: 38 },
        xaxis: {
          ...layout.xaxis,
          title: { text: "Sequência de soldas parecidas", font: { size: 10 } },
        },
        annotations: selected.series.length
          ? []
          : [
              {
                text: "Avaliação disponível com 40 soldas parecidas",
                showarrow: false,
                xref: "paper",
                yref: "paper",
                x: 0.5,
                y: 0.5,
              },
            ],
      },
      plotConfig,
    ),
  ]);
}
