import { showDate } from "./ui.js?v=655cb6b60bc3";
import { historyPeriods } from "./manager-analytics.js?v=655cb6b60bc3";

export async function drawHistory(node, points, sensors, focus, range, mode, stops, select) {
  // Agregar somente as soldas do período evita incluir o restante do mês.
  const within = points.filter(p => p.row.recorded_at.slice(0,10) >= range[0] && p.row.recorded_at.slice(0,10) < range[1]);
  const periods = historyPeriods(within, mode, sensors);
  if (mode === "month" && periods.length && periods[0].date < range[0]) periods[0].date = range[0];
  const traces = [], shapes = [];
  const labels = {weld:"Média da solda", day:"Média diária", month:"Média mensal"};
  const x = periods.map(p => p.date);
  const details = periods.map(p => [p.day, p.weld ?? null, p.n]);
  const layout = {
    height: 269, margin: {l: 37, r: 5, t: 4, b: 26}, showlegend: false,
    font: {family: "Inter, Segoe UI, sans-serif", size: 10, color: "#4c6078"},
    paper_bgcolor: "transparent", plot_bgcolor: "transparent", separators: ",.",
    hovermode: "closest", dragmode: "zoom",
    xaxis: {type:"date", anchor:"y" + sensors.length, range, nticks:5, tickformat:"%d/%m/%y", gridcolor:"#e6edf3",
      showspikes:true, spikemode:"across", spikesnap:"cursor"},
  };
  sensors.forEach((sensor, i) => {
    const index = i ? String(i+1) : "", axis = "y" + index;
    const top = 1 - i / sensors.length, bottom = 1 - (i+1) / sensors.length;
    layout["yaxis" + index] = {domain:[bottom + .015, top - .015], nticks:3, gridcolor:"#e6edf3", zeroline:false};
    const track = periods.map(p => p.signals[sensor.id]);
    const shared = {x, yaxis:axis, type:"scatter", mode:"lines", connectgaps:false};
    const low = track.map(p => p.low), high = track.map(p => p.high);
    traces.push({...shared, y:low, line:{width:0}, hoverinfo:"skip"});
    traces.push({...shared, y:high, line:{width:0}, fill:"tonexty", fillcolor:sensor.cor+"19", hoverinfo:"skip"});
    traces.push({...shared, y:track.map(p => p.value), name:sensor.nome, customdata:details,
      line:{color:sensor.cor,width:1.55}, mode:x.length < 2 ? "lines+markers" : "lines",
      hovertemplate:`${labels[mode]}: %{y:.3f} ${sensor.unidade}<br>%{x|%d/%m/%Y} · %{customdata[2]} solda(s)<extra>${sensor.nome}</extra>`});
    const flagged = track.map((p, j) => p.outside && p.value != null ? j : -1).filter(j => j >= 0);
    // O modo por solda mostra todos os pontos fora da faixa. Nos agrupados, o ponto marca períodos com desvio.
    traces.push({type:"scatter", mode:"markers", yaxis:axis, name:"Desvio",
      x:flagged.map(j => x[j]), y:flagged.map(j => track[j].value), customdata:flagged.map(j => details[j]),
      marker:{color:"#d66359",size:4,opacity:.7}, hovertemplate:mode === "weld" ?
        "Média da solda fora da faixa<extra></extra>" : "Desvios recorrentes no período<extra></extra>"});
  });
  const viewDays = (Date.parse(range[1]) - Date.parse(range[0])) / 86400000;
  const markers = new Map();
  for (const stop of stops) {
    const date = stop.inicio.slice(0,10);
    if (!x.length || date < range[0] || date >= range[1]) continue;
    const group = viewDays > 150 ? date.slice(0,7) : date;
    if (!markers.has(group)) markers.set(group,date);
  }
  for (const date of markers.values())
    shapes.push({type:"line", xref:"x", yref:"paper", x0:date, x1:date, y0:0,y1:1,
      line:{color:"#a3adb9",dash:"dot",width:.8},layer:"below"});
  if (focus) shapes.push({type:"line", xref:"x", yref:"paper", x0:focus, x1:focus, y0:0,y1:1,line:{color:"#138779",width:1}});
  layout.shapes = shapes;
  if (!x.length) layout.annotations = [{text:"Sem soldas neste recorte",xref:"paper",yref:"paper",x:.5,y:.5,showarrow:false}];
  await Plotly.react(node, traces, layout, {responsive:true, displaylogo:false, displayModeBar:false});
  node.removeAllListeners?.("plotly_click");
  node.on("plotly_click", event => {
    const point = event.points.find(item => item.customdata);
    if (!point) return;
    const [day, weld, n] = point.customdata;
    if (n) select(day, weld, sensors[Math.floor(point.curveNumber / 4)]?.id);
  });
  node.setAttribute("aria-label", `Histórico dos sensores${focus ? ` · dia em foco ${showDate(focus)}` : ""}`);
}

export function drawRelief(node, map, sensor) {
  const {relevo, selecionada} = map;
  const colorScale = [[0,"#179b8b"],[.32,"#69c5ae"],[.6,"#f2ca7e"],[1,"#d66258"]];
  const values = relevo.curvas.flatMap(row => row.desvios.filter(Number.isFinite).map(Math.abs));
  const max = Math.max(.001, ...values);
  const traces = relevo.curvas.map((row, index) => ({
    type:"scatter3d", mode:"lines", name:`#${row.id}`, x:relevo.pontos,
    y:relevo.pontos.map(() => index + 1), z:row.desvios,
    line:{width:row.id === selecionada ? 5 : 3,
          color:row.desvios.map(value => value == null ? 0 : Math.abs(value)),
          cmin:0, cmax:max, colorscale:colorScale,
          showscale:index === 0, colorbar:{title:{text:`|Δ| ${sensor.unidade}`}, thickness:9, len:.57}},
    hovertemplate:`Solda #${row.id}<br>Ponto %{x}<br>%{z:.3f} ${sensor.unidade}<extra></extra>`,
  }));
  return Plotly.react(node, traces, {
    uirevision:`${selecionada}-${sensor.id}`, showlegend:false,
    margin:{l:0,r:0,t:0,b:0}, paper_bgcolor:"transparent",
    scene:{
      bgcolor:"transparent",
      aspectmode:"manual",aspectratio:{x:1.55,y:.94,z:.67},
      camera:{eye:{x:1.17,y:-1.58,z:.84},projection:{type:"orthographic"}},
      xaxis:{title:{text:"Ponto do ciclo",font:{size:10}},nticks:5,gridcolor:"#dce5ee"},
      yaxis:{title:{text:"Soldas comparáveis",font:{size:10}},nticks:4,gridcolor:"#dce5ee"},
      zaxis:{title:{text:`Desvio (${sensor.unidade})`,font:{size:10}},nticks:4,gridcolor:"#dce5ee"},
    },
  },{responsive:true,displaylogo:false,displayModeBar:false});
}
