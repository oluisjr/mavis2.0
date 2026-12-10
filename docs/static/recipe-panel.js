import { $, element, fmt, count, showTime, tableRow } from "./ui.js?v=f4ebe11e2759";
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
    `${count(report.total)} soldas na receita · ${count(report.contexts)} no contexto · até ${showTime(report.origin)}`;
  const table = element("table", "recipe-stats"),
    head = element("thead"),
    header = element("tr");
  for (const label of [
    "Sensor",
    "Média receita¹",
    "Média contexto",
    "CV contexto",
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
  $("recipe-table").replaceChildren(
    table,
    element(
      "p",
      "method",
      "¹ Média descritiva da receita, incluindo seus diferentes materiais e dimensões; a comparação de mudança usa apenas o mesmo contexto.",
    ),
  );
  const eligible = report.sensors.filter((s) => s.pct != null),
    selected = report.sensors.find((s) => s.id === sensorId);
  $("control-title").textContent =
    `Controle histórico · ${selected.nome} (${selected.unidade})`;
  $("recipe-reading").textContent = selected.text;
  $("recipe-control-reading").textContent = selected.series.length
    ? `EWMA ${selected.ewmaAlert ? "sinaliza deslocamento" : "dentro dos limites na última observação"}; CUSUM ${selected.cusumAlert ? "acumulou desvio acima de 5σ" : "abaixo do limiar de 5σ"}. Verifique a condição do sensor e o processo com a equipe responsável. Estes sinais não confirmam falha.`
    : "Amostra insuficiente neste contexto. As médias da receita continuam disponíveis na tabela.";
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
            color: eligible.map((s) => (s.pct > 0 ? "#bb8054" : "#438b83")),
          },
          hovertemplate: "%{y}: %{x:.2f}%<extra></extra>",
        },
      ],
      {
        ...structuredClone(layout),
        xaxis: {
          ...layout.xaxis,
          title: {
            text: "Variação da média no contexto (%)",
            font: { size: 10 },
          },
        },
        annotations: eligible.length
          ? []
          : [
              {
                text: "Histórico insuficiente para comparar as janelas",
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
              name: "Limite inferior EWMA",
              x: selected.series.map((p) => p.index),
              y: selected.series.map((p) => p.low),
              line: { width: 1, color: "#c3d5d8" },
              hoverinfo: "skip",
            },
            {
              type: "scatter",
              mode: "lines",
              name: "Limite superior EWMA",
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
              name: "EWMA",
              x: selected.series.map((p) => p.index),
              y: selected.series.map((p) => p.ewma),
              line: { width: 2, color: "#17866d" },
            },
          ]
        : [],
      {
        ...structuredClone(layout),
        yaxis: {...layout.yaxis,type:'linear',tickformat:'.3~f'},
        showlegend: true,
        legend: { orientation: "h", y: 1.25, font: { size: 9 } },
        margin: { ...layout.margin, t: 38 },
        xaxis: {
          ...layout.xaxis,
          title: { text: "Ordem da solda no contexto", font: { size: 10 } },
        },
        annotations: selected.series.length
          ? []
          : [
              {
                text: "Controle disponível com ≥ 40 soldas comparáveis",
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
