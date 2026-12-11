import { compare, comparable, finite, quantile, weldGeometry } from "./supabase-analytics.js?v=440c51133205";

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

export function trendReadings(rows, target, focus, catalog, sensors) {
  if (!target) return {};
  const previous = comparable(rows, target);
  const through = [...previous, target];
  const geometry = weldGeometry(target);
  const exact = Boolean(geometry && previous.length >= 30 && previous.every(row => weldGeometry(row) === geometry));
  return Object.fromEntries(sensors.map(sensor => {
    const id = sensor.id;
    const scale = catalog.scales[id];
    const index = catalog.sensor_order.indexOf(id);
    const recent = through.slice(-31);
    const days = new Map();
    const begin = dateShift(focus, -13);
    for (const row of through) {
      const day = dayOf(row);
      const value = row.means[index];
      if (day < begin || day > focus || !Number.isFinite(value)) continue;
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(value);
    }
    const split = dateShift(focus, -6);
    const before = [], after = [];
    for (const [day, values] of days) (day < split ? before : after).push(average(values));
    const inicial = average(before), final = average(after);
    const global = before.length >= 3 && after.length >= 3 ? {
      inicial, final, before: before.length, after: after.length,
      delta: final - inicial,
      percentual: Math.abs(inicial) >= 1 / scale ? 100 * (final - inicial) / Math.abs(inicial) : null,
      direcao: Math.abs(final - inicial) <= 1 / scale ? "estavel" : final > inicial ? "alta" : "queda",
    } : null;
    const perWeld = compare(recent.map(row => row.means[index]), scale, {minimum: 13, means: true, perWeld: true});
    return [id, {global, perWeld, exact, ids: recent.map(row => row.weld_id)}];
  }));
}

/** Intervalo com início inclusivo e fim exclusivo, como usado pelo histórico. */
export function periodSummary(points, start, end) {
  const included = points.filter(p => dayOf(p.row) >= start && dayOf(p.row) < end);
  const evaluated = included.filter(p => Object.values(p.signals).some(signal => signal.outside != null));
  return {total: included.length, withCurve: included.filter(p => p.row.points > 0).length,
    evaluated: evaluated.length, outside: evaluated.filter(p => Object.values(p.signals).some(signal => signal.outside)).length};
}
