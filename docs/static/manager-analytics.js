import { compare, finite, quantile, weldGeometry } from "./supabase-analytics.js?v=655cb6b60bc3";

export const sensorColors = {
  CORRENTE: "#256ec4",
  VELOCIDADE: "#138773",
  PRESSAO_SOLDA: "#aa751a",
  PRESSAO_MARTELADOR: "#8057bb",
};
export const dayOf = row => row.recorded_at.slice(0, 10);
export const dateShift = (day, amount) => {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
};
const average = values => {
  const valid = finite(values);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
};
export const byMaterial = (rows, entry, exit) => rows.filter(row =>
  (!entry || String(row.material_in) === entry) && (!exit || String(row.material_out) === exit),
);
const context = row => [row.recipe_id, row.material_in, row.material_out, row.measp].join("|");

/** A faixa de cada ponto usa somente soldas anteriores com curva no mesmo contexto. */
export function historicalSignals(rows, order, sensors) {
  const histories = new Map(), sameGeometry = new Map(), points = [];
  for (let i = 0; i < rows.length;) {
    let end = i + 1;
    while (end < rows.length && rows[end].recorded_at === rows[i].recorded_at) end++;
    for (const row of rows.slice(i, end)) {
      const key = context(row), geometry = weldGeometry(row);
      const exact = geometry ? sameGeometry.get(key + "|" + geometry) : null;
      const previous = exact?.length >= 30 ? exact : histories.get(key) ?? [];
      const signals = Object.fromEntries(sensors.map(sensor => {
        const index = order.indexOf(sensor.id);
        const reference = finite(previous.map(weld => weld.means[index]));
        const value = row.means[index] ?? null;
        const low = reference.length >= 12 ? quantile(reference, .05) : null;
        const high = reference.length >= 12 ? quantile(reference, .95) : null;
        const outside = value != null && low != null ? value < low || value > high : null;
        return [sensor.id, { value, low, high, outside }];
      }));
      points.push({ row, signals });
    }
    for (const row of rows.slice(i, end)) {
      if (!row.points) continue;
      const key = context(row), previous = histories.get(key) ?? [];
      histories.set(key, [...previous.slice(-29), row]);
      const geometry = weldGeometry(row);
      if (geometry) {
        const geometricKey = key + "|" + geometry;
        const exact = sameGeometry.get(geometricKey) ?? [];
        sameGeometry.set(geometricKey, [...exact.slice(-29), row]);
      }
    }
    i = end;
  }
  return points;
}

export function historyPeriods(points, mode, sensors) {
  if (mode === "weld") return points.map(({row, signals}) => ({
    date: row.recorded_at, day: dayOf(row), weld: row.weld_id, n: 1, signals,
  }));
  const keyOf = row => mode === "month" ? dayOf(row).slice(0, 7) + "-01" : dayOf(row);
  const buckets = new Map();
  for (const record of points) {
    const key = keyOf(record.row);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(record);
  }
  if (!points.length) return [];
  const output = [];
  for (let day = keyOf(points[0].row); day <= keyOf(points.at(-1).row);) {
    const group = buckets.get(day) ?? [];
    output.push({
      date: day, day: group.at(-1) ? dayOf(group.at(-1).row) : day, n: group.length,
      signals: Object.fromEntries(sensors.map(({id}) => {
        const data = group.map(row => row.signals[id]);
        const matched = data.filter(p => p.outside != null);
        return [id, {
          value: average(data.map(p => p.value)),
          low: matched.length === data.length ? average(matched.map(p => p.low)) : null,
          high: matched.length === data.length ? average(matched.map(p => p.high)) : null,
          outside: matched.length >= 3 && matched.filter(p => p.outside).length >= Math.max(2, Math.ceil(matched.length * .35)),
        }];
      })),
    });
    if (mode === "day") day = dateShift(day, 1);
    else {
      const next = new Date(day + "T00:00:00Z");
      next.setUTCMonth(next.getUTCMonth() + 1);
      day = next.toISOString().slice(0, 10);
    }
  }
  return output;
}

/** Análise descritiva das soldas no intervalo [início, fim), com até 30 mais recentes. */
export function trendReadings(rows, range, catalog, sensors) {
  const [start, end] = range;
  const included = rows.filter(row => dayOf(row) >= start && dayOf(row) < end)
    .slice().sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.weld_id - b.weld_id);
  const recent = included.slice(-30);
  const contexts = new Set(included.map(row => [row.material_in, row.material_out, row.measp, weldGeometry(row)].join('|'))).size;
  const recentContexts = new Set(recent.map(row => [row.material_in, row.material_out, row.measp, weldGeometry(row)].join('|'))).size;
  return Object.fromEntries(sensors.map(sensor => {
    const scale = catalog.scales[sensor.id];
    const index = catalog.sensor_order.indexOf(sensor.id);
    const values = finite(included.map(row => row.means[index]));
    const split = Math.floor(values.length / 2);
    const first = values.slice(0, split), last = values.slice(split);
    let global = null;
    // Mínimo explícito: quatro leituras em cada metade, sem preencher dias vazios.
    if (first.length >= 4 && last.length >= 4) {
      const inicial = average(first), final = average(last), delta = final - inicial;
      global = {inicial, final, delta, before:first.length, after:last.length,
        percentual:Math.abs(inicial) >= 1 / scale ? 100 * delta / Math.abs(inicial) : null,
        direcao:Math.abs(delta) <= 1 / scale ? 'estavel' : delta > 0 ? 'alta' : 'queda'};
    }
    const valuesRecent = recent.map(row => row.means[index]);
    const perWeld = compare(valuesRecent, scale, {minimum:8, means:true, perWeld:true});
    return [sensor.id, {global, perWeld, ids:recent.map(row => row.weld_id),
      recentCount:recent.length, recentValid:finite(valuesRecent).length, total:included.length,
      valid:values.length, contexts, recentContexts, range:[start,end]}];
  }));
}

/** Agrupa o tempo de paradas dentro do intervalo, inclusive episódios que atravessam limites. */
export function periodStops(stops, [start, end]) {
  const parse = v => Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(v) ? v : v + 'Z');
  const from = parse(start + 'T00:00:00'), to = parse(end + 'T00:00:00');
  const groups = new Map(), episodes = [];
  for (const stop of stops) {
    const begin = parse(stop.inicio), finish = parse(stop.fim);
    const minutes = (Math.min(finish, to) - Math.max(begin, from)) / 60000;
    if (!(minutes > 0)) continue;
    episodes.push({...stop, minutos_periodo:minutes});
    const group = groups.get(stop.codigo) ?? {codigo:stop.codigo, nome:stop.nome, minutos:0, episodios:0};
    group.minutos += minutes; group.episodios++; groups.set(stop.codigo, group);
  }
  return {episodes, groups:[...groups.values()].sort((a,b) => b.minutos - a.minutos),
    minutes:episodes.reduce((sum, stop) => sum + stop.minutos_periodo, 0)};
}

/** Intervalo com início inclusivo e fim exclusivo, como usado pelo histórico. */
export function periodSummary(points, start, end) {
  const included = points.filter(p => dayOf(p.row) >= start && dayOf(p.row) < end);
  const evaluated = included.filter(p => Object.values(p.signals).some(signal => signal.outside != null));
  return {total: included.length, withCurve: included.filter(p => p.row.points > 0).length,
    evaluated: evaluated.length, outside: evaluated.filter(p => Object.values(p.signals).some(signal => signal.outside)).length};
}
