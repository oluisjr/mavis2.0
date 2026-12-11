/** Analysis of measured welds. All functions consume data returned by the protected database. */
export const finite = (values) =>
  values.filter((v) => v != null && Number.isFinite(v));
export function quantile(values, p) {
  const sorted = finite(values).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p,
    i = Math.floor(pos),
    fraction = pos - i;
  return (
    sorted[i] +
    (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * fraction
  );
}
export const median = (values) => quantile(values, 0.5);
const avg = (values) => {
  const v = finite(values);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
};
const standardDeviation = (values) => {
  const v = finite(values),
    mean = avg(v);
  return v.length > 1
    ? Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (v.length - 1))
    : null;
};
function rng(seed = 628) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function interval(first, last, method) {
  if (first.length < 4 || last.length < 4) return null;
  const random = rng();
  function draw(values) {
    const n = values.length,
      block = Math.max(2, Math.round(n ** (1 / 3))),
      out = [];
    for (let r = 0; r < 500; r++) {
      const sample = [];
      while (sample.length < n) {
        const start = Math.floor(random() * n);
        for (let j = 0; j < block && sample.length < n; j++)
          sample.push(values[(start + j) % n]);
      }
      out.push(method(sample));
    }
    return out;
  }
  const a = draw(first),
    b = draw(last),
    delta = a.map((v, i) => b[i] - v);
  return [quantile(delta, 0.025), quantile(delta, 0.975)];
}
export function compare(
  values,
  scale,
  { minimum = 8, means = false, perWeld = false } = {},
) {
  const positions = values
    .map((v, i) => [v, i])
    .filter(([v]) => v != null && Number.isFinite(v));
  if (positions.length < minimum) return null;
  const valid = positions.map(([v]) => v),
    n = Math.max(means ? 4 : 2, Math.ceil(valid.length * 0.2));
  const first = valid.slice(0, n),
    last = valid.slice(-n),
    method = means ? avg : median;
  const initial = method(first),
    final = method(last),
    delta = final - initial;
  const pct =
    Math.abs(initial) >= 1 / scale ? (delta / Math.abs(initial)) * 100 : null;
  const result = {
    inicial: initial,
    final,
    delta,
    percentual: pct,
    intervalos: n,
    direcao:
      Math.abs(delta) <= 1 / scale + 1e-12
        ? "estavel"
        : delta > 0
          ? "alta"
          : "queda",
    validos: valid.length,
    ic_delta: interval(first, last, method),
  };
  if (means) {
    result.por_grupo = n;
    result.soldas = valid.length;
    result.ic95 = result.ic_delta;
  }
  if (perWeld) {
    const distance =
      median(positions.slice(-n).map(([, i]) => i)) -
      median(positions.slice(0, n).map(([, i]) => i));
    result.por_solda = pct == null ? null : pct / distance;
    result.delta_por_solda = delta / distance;
  }
  return result;
}
export function weldRecord(row) {
  return {
    id: row.weld_id,
    receita: row.recipe_id,
    datahora: row.recorded_at,
    entrada: row.material_in,
    saida: row.material_out,
    measp: row.measp,
    pontos: row.points,
    origem: row.source,
    espessura_entrada: row.thickness_in,
    espessura_saida: row.thickness_out,
    largura_entrada: row.width_in,
    largura_saida: row.width_out,
  };
}
const geometryFields = ["thickness_in", "thickness_out", "width_in", "width_out"];
export function weldGeometry(row) {
  return geometryFields.every(key => Number.isFinite(row[key]))
    ? geometryFields.map(key => row[key]).join("|")
    : null;
}
export function comparable(rows, target) {
  const compatible = rows.filter(
    (r) =>
      r.points > 0 &&
      r.recorded_at < target.recorded_at &&
      r.recipe_id === target.recipe_id &&
      r.material_in === target.material_in &&
      r.material_out === target.material_out &&
      r.measp === target.measp,
  );
  const geometry = weldGeometry(target);
  const identical = geometry ? compatible.filter(row => weldGeometry(row) === geometry) : [];
  // Mantém um mínimo de histórico antes de restringir a referência às dimensões exatas.
  return identical.length >= 30 ? identical : compatible;
}
const feature = (row, id, catalog, field) =>
  row.features[catalog.sensor_order.indexOf(id)]?.[field] ?? null;
const meanValue = (row, id, catalog) =>
  row.means[catalog.sensor_order.indexOf(id)] ?? null;
function periodKey(date, period) {
  return period === "dia"
    ? date.slice(0, 10)
    : period === "mes"
      ? date.slice(0, 7) + "-01"
      : date.slice(0, 4) + "-01-01";
}
export function periodHistory(rows, sensor, catalog, period) {
  if (!rows.length) return [];
  const groups = new Map();
  for (const row of rows) {
    const key = periodKey(row.recorded_at, period);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const start = periodKey(rows[0].recorded_at, period),
    end = periodKey(rows.at(-1).recorded_at, period),
    output = [];
  for (
    let date = new Date(start + "T00:00:00Z");
    date.toISOString().slice(0, 10) <= end;

  ) {
    const key = date.toISOString().slice(0, 10),
      group = groups.get(key) ?? [];
    const p99 = group.map((r) => feature(r, sensor, catalog, 1));
    const peaks = group.filter((r) => feature(r, sensor, catalog, 2) != null);
    let peakRow = null;
    for (const r of peaks)
      if (
        !peakRow ||
        feature(r, sensor, catalog, 2) > feature(peakRow, sensor, catalog, 2)
      )
        peakRow = r;
    output.push({
      inicio: key,
      p90: quantile(p99, 0.9),
      pico: peakRow ? feature(peakRow, sensor, catalog, 2) : null,
      validas: finite(p99).length,
      solda_pico: peakRow?.weld_id ?? null,
    });
    if (period === "dia") date.setUTCDate(date.getUTCDate() + 1);
    else if (period === "mes") date.setUTCMonth(date.getUTCMonth() + 1);
    else date.setUTCFullYear(date.getUTCFullYear() + 1);
  }
  return output;
}
function profile(row, reference, curves, sensor) {
  const selected = curves.get(row.weld_id),
    output = [];
  let outside = 0,
    comparablePoints = 0,
    longest = 0,
    run = 0,
    previousSign = 0;
  for (let i = 0; i < selected.points.length; i++) {
    const values = reference.map(
      (r) => curves.get(r.weld_id)?.[sensor]?.[i] ?? null,
    );
    const enough = finite(values).length >= 12;
    const low = enough ? quantile(values, 0.05) : null,
      high = enough ? quantile(values, 0.95) : null,
      value = selected[sensor][i];
    let sign = 0;
    if (value != null && enough) {
      comparablePoints++;
      sign = value < low ? -1 : value > high ? 1 : 0;
      if (sign) outside++;
    }
    run = sign ? (sign === previousSign ? run + 1 : 1) : 0;
    longest = Math.max(longest, run);
    previousSign = sign;
    output.push({
      ponto: selected.points[i],
      valor: value,
      p05: low,
      p95: high,
      mediana: enough ? median(values) : null,
    });
  }
  return {
    curve: output,
    outside,
    comparablePoints,
    longest,
    valid: finite(selected[sensor]).length,
  };
}
function triage(global, recent, peaks, scale, profile) {
  const elevated = (m) =>
    m && m.direcao === "alta" && (m.percentual == null || m.percentual >= 5);
  const reasons = [];
  if (elevated(global) && global.ic_delta?.[0] > 0)
    reasons.push("Oscilação global");
  if (elevated(recent) && recent.ic_delta?.[0] > 0)
    reasons.push("Oscilação entre soldas");
  const current = peaks.at(-1) ?? null,
    prior = finite(peaks.slice(0, -1));
  let limit = null;
  if (prior.length >= 12) {
    const spread = Math.max(
      0.5 / scale,
      (quantile(prior, 0.75) - quantile(prior, 0.25)) / 1.349,
    );
    limit = Math.max(quantile(prior, 0.95), median(prior) + 3.5 * spread);
  }
  let state;
  if (reasons.length) state = "elevada";
  else if (limit != null && current != null && current > limit) {
    state = "pico";
    reasons.push("Pico acima da faixa robusta das curvas anteriores");
  } else if (
    profile.comparablePoints &&
    profile.longest >= 0.5 * profile.valid
  ) {
    state = "perfil";
    reasons.push("Deslocamento sustentado no perfil da curva");
  } else if (elevated(global) || elevated(recent)) {
    state = "atencao";
    reasons.push("Aumento observado com incerteza na comparação");
  } else if (
    !global ||
    !recent ||
    !global.ic_delta ||
    !recent.ic_delta ||
    limit == null ||
    current == null
  )
    state = "insuficiente";
  else if (
    [global, recent].some(
      (m) => m.ic_delta[1] > Math.max(1 / scale, 0.05 * Math.abs(m.inicial)),
    )
  ) {
    state = "atencao";
    reasons.push("A variação histórica deixa a tendência inconclusiva");
  } else state = "normal";
  return {
    estado: state,
    motivos: reasons,
    pico: current,
    limite_pico: limit,
    trecho: profile.longest,
  };
}
export function buildPanel(
  rows,
  fullRecipe,
  target,
  catalog,
  curves,
  forecast,
  validation,
) {
  const curveRows = rows.filter((r) => r.points > 0),
    historical = comparable(fullRecipe, target).slice(-30),
    recent = [...comparable(rows, target).slice(-30), target],
    meanRows = [...historical, target];
  const indicators = {};
  for (const sensor of catalog.sensores) {
    const id = sensor.id,
      scale = catalog.scales[id],
      ref = historical.filter((r) => meanValue(r, id, catalog) != null);
    const p = profile(target, ref, curves, id);
    const periods = Object.fromEntries(
      ["dia", "mes", "ano"].map((period) => [
        period,
        periodHistory(curveRows, id, catalog, period),
      ]),
    );
    const global = compare(
        periods.dia.map((r) => r.p90),
        scale,
      ),
      perWeld = compare(
        recent.map((r) => feature(r, id, catalog, 1)),
        scale,
        { minimum: 13, perWeld: true },
      );
    const values = curves.get(target.weld_id)[id],
      means = meanRows.map((r) => meanValue(r, id, catalog));
    indicators[id] = {
      graficos: { solda: p.curve, ...periods },
      global,
      por_solda: perWeld,
      referencias: ref.length,
      fora: p.outside,
      comparaveis: p.comparablePoints,
      triagem: triage(
        global,
        perWeld,
        recent.map((r) => feature(r, id, catalog, 2)),
        scale,
        p,
      ),
      media: meanValue(target, id, catalog),
      medias_comparaveis: means,
      soldas_comparaveis: meanRows.map((r) => r.weld_id),
      tendencia_media: compare(means, scale, { minimum: 13, means: true }),
      estatisticas: {
        mediana: median(values),
        desvio_padrao: standardDeviation(values),
        p05: quantile(values, 0.05),
        p95: quantile(values, 0.95),
      },
    };
  }
  const options = curveRows.slice(-20).reverse();
  if (!options.some((r) => r.weld_id === target.weld_id)) options.push(target);
  return {
    soldas: rows.length,
    com_curva: curveRows.length,
    comparaveis: recent.length,
    selecionada: weldRecord(target),
    opcoes: options.map(weldRecord),
    receitas_mistas: false,
    indicadores: indicators,
    picos_disponiveis: true,
    periodo: { inicio: rows[0].recorded_at, fim: rows.at(-1).recorded_at },
    previsao: forecast,
    validacao: validation,
  };
}
export function mapPlan(rows, target, sensor, catalog) {
  const all = comparable(rows, target),
    recent = all.slice(-18),
    eligible = all.filter((r) => meanValue(r, sensor, catalog) != null);
  const cutoff = eligible.length > 12 ? eligible[11].recorded_at : null;
  const window = cutoff
    ? recent.filter(
        (r) => r.recorded_at > cutoff && meanValue(r, sensor, catalog) != null,
      )
    : [];
  const reference = window.length
    ? eligible.filter((r) => r.recorded_at < window[0].recorded_at).slice(-30)
    : [];
  return {
    recent,
    window,
    reference,
    needed: [
      ...new Map(
        [...recent, ...reference, target].map((r) => [r.weld_id, r]),
      ).values(),
    ],
  };
}
function localOscillation(values) {
  return values.map((v, i) => {
    const window = finite(
      values.slice(Math.max(0, i - 4), Math.min(values.length, i + 5)),
    );
    return v == null || window.length < 3 ? null : Math.abs(v - median(window));
  });
}
export function buildMap(rows, target, sensor, catalog, decoded) {
  const plan = mapPlan(rows, target, sensor, catalog),
    displayed = [...plan.recent, target];
  const curves = displayed.map((r) => {
    const c = decoded.get(r.weld_id);
    return {
      id: r.weld_id,
      datahora: r.recorded_at,
      pontos: c.points,
      valores: c[sensor],
      oscilacoes: localOscillation(c[sensor]),
    };
  });
  let relief = null;
  if (plan.reference.length >= 12 && plan.window.length) {
    const points = decoded.get(target.weld_id).points;
    const medians = points.map((_, i) => {
      const v = plan.reference.map((r) => decoded.get(r.weld_id)[sensor][i]);
      return finite(v).length >= 12 ? median(v) : null;
    });
    const entries = [...plan.window, target].map((r) => ({
      id: r.weld_id,
      desvios: points.map((_, i) => {
        const v = decoded.get(r.weld_id)[sensor][i];
        return v == null || medians[i] == null ? null : v - medians[i];
      }),
    }));
    const face = entries.some(
      (r, i) =>
        i > 0 &&
        r.desvios.some(
          (v, j) =>
            j > 0 &&
            [
              v,
              r.desvios[j - 1],
              entries[i - 1].desvios[j],
              entries[i - 1].desvios[j - 1],
            ].every((x) => x != null),
        ),
    );
    if (face)
      relief = {
        referencias: plan.reference.length,
        pontos: points,
        curvas: entries,
      };
  }
  return { selecionada: target.weld_id, curvas: curves, relevo: relief };
}
export function buildForecast(validation, origin, rows) {
  const base = {
    origem: origin,
    fim: new Date(Date.parse(origin + "Z") + 8 * 3600000)
      .toISOString()
      .slice(0, 19),
    horizonte_horas: 8,
    cobertura_paradas: validation?.fim,
  };
  const model = validation?.modelos?.curvas;
  if (!model?.calibracao_com_aviso)
    return {
      ...base,
      estado: "sem_modelo",
      mensagem: "O histórico ainda não contém um modelo calibrado.",
    };
  if (origin < validation.inicio_teste)
    return {
      ...base,
      estado: "sem_modelo",
      mensagem:
        "Esta solda pertence à calibração. Selecione uma solda posterior ao início do teste.",
    };
  if (rows.length < 3)
    return {
      ...base,
      estado: "insuficiente",
      mensagem:
        "São necessárias três soldas elegíveis nas oito horas anteriores à origem.",
    };
  const score = median(rows.map((r) => r.score_curves)),
    warning = score > model.limiar,
    sample = warning ? model.calibracao_com_aviso : model.calibracao_sem_aviso;
  if (!sample.total)
    return {
      ...base,
      estado: "insuficiente",
      mensagem: "O estado selecionado não tem janelas de calibração.",
    };
  return {
    ...base,
    estado: "experimental",
    escore: score,
    limiar: model.limiar,
    aviso: warning,
    soldas: rows.length,
    amostra: sample,
    probabilidade: (sample.casos + 0.5) / (sample.total + 1),
    teste: warning ? model.com_aviso : model.sem_aviso,
    fora_cobertura: origin > validation.fim + "T23:59:59",
  };
}
export async function decodeCurve(record, catalog) {
  if (record.encoding !== "mavis-f64-zlib-v1")
    throw new Error("Formato da curva não suportado.");
  const compressed = Uint8Array.from(atob(record.payload), (c) =>
    c.charCodeAt(0),
  );
  const stream = new Blob([compressed])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const buffer = await new Response(stream).arrayBuffer(),
    view = new DataView(buffer);
  const columns = catalog.sensor_order.length + 1,
    points = buffer.byteLength / (columns * 8);
  if (!Number.isInteger(points))
    throw new Error("Registro de curva incompleto.");
  const output = {
    points: Array.from({ length: points }, (_, i) =>
      view.getFloat64(i * 8, true),
    ),
  };
  catalog.sensor_order.forEach((s, col) => {
    output[s] = Array.from({ length: points }, (_, i) => {
      const raw = view.getFloat64(((col + 1) * points + i) * 8, true);
      return Number.isFinite(raw) ? raw / catalog.scales[s] : null;
    });
  });
  return output;
}

const MIN_RECIPE_PATTERN = 12;
const CONTEXT_PATTERN_SIZE = 30;

function patternRange(values) {
  return { low: quantile(values, .05), center: median(values), high: quantile(values, .95) };
}

export function recipePattern(rows, recipe, before, target, catalog) {
  const history = rows.filter(row => row.recipe_id === recipe && row.points > 0 && row.recorded_at < before)
    .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.weld_id - b.weld_id);
  const geometry = target ? weldGeometry(target) : null;
  const comparable = geometry != null && [target.material_in, target.material_out, target.measp].every(Number.isFinite)
    ? history.filter(row => row.material_in === target.material_in && row.material_out === target.material_out &&
        row.measp === target.measp && weldGeometry(row) === geometry)
    : [];
  return catalog.sensores.map(sensor => {
    const recipeValues = finite(history.map(row => meanValue(row, sensor.id, catalog)));
    const sameContext = comparable.filter(row => Number.isFinite(meanValue(row, sensor.id, catalog)));
    const sample = sameContext.slice(0, CONTEXT_PATTERN_SIZE);
    const context = sample.length === CONTEXT_PATTERN_SIZE ? {
      ...patternRange(sample.map(row => meanValue(row, sensor.id, catalog))),
      start: sample[0].recorded_at,
      end: sample.at(-1).recorded_at,
      n: sample.length,
    } : null;
    const value = target ? meanValue(target, sensor.id, catalog) : null;
    const direction = context == null || !Number.isFinite(value) ? null :
      value < context.low ? "below" : value > context.high ? "above" : "within";
    return {
      ...sensor, value, direction, context, comparableCount: sameContext.length,
      contextMinimum: CONTEXT_PATTERN_SIZE,
      general: recipeValues.length >= MIN_RECIPE_PATTERN ? { ...patternRange(recipeValues), n: recipeValues.length } : null,
      generalCount: recipeValues.length,
      generalMinimum: MIN_RECIPE_PATTERN,
    };
  });
}

export function recipeOverview(rows, target, catalog) {
  const history = rows.filter((r) => r.recorded_at <= target.recorded_at);
  const dimensions = [
    "material_in",
    "material_out",
    "measp",
    "thickness_in",
    "thickness_out",
    "width_in",
    "width_out",
  ];
  const context = history.filter((r) =>
    dimensions.every((k) => r[k] === target[k]),
  );
  const sensors = catalog.sensores.map((sensor) => {
    const scale = catalog.scales[sensor.id],
      all = history.map((r) => meanValue(r, sensor.id, catalog));
    const x = finite(context.map((r) => meanValue(r, sensor.id, catalog))),
      n = x.length;
    const mean = avg(x),
      sd = standardDeviation(x);
    const out = {
      ...sensor,
      recipeMean: avg(all),
      mean,
      sd,
      n,
      cv:
        mean != null && Math.abs(mean) >= 1 / scale && sd != null
          ? (100 * sd) / Math.abs(mean)
          : null,
    };
    if (n < 40)
      return {
        ...out,
        text: `${sensor.nome}: média ${mean?.toFixed(3) ?? "—"} em ${n} soldas deste contexto. A comparação temporal exige ao menos 40 soldas.`,
        series: [],
      };
    const nr = Math.min(100, Math.floor(0.7 * n)),
      baseline = x.slice(0, nr),
      recent = x.slice(-Math.min(30, n - nr));
    const center = median(baseline),
      sigma = Math.max(
        0.5 / scale,
        median(baseline.map((v) => Math.abs(v - center))) * 1.4826,
      );
    const initial = avg(baseline),
      final = avg(recent),
      delta = final - initial,
      pct =
        Math.abs(initial) >= 1 / scale
          ? (100 * delta) / Math.abs(initial)
          : null;
    const ci = interval(baseline, recent, avg),
      low = center - 3 * sigma,
      high = center + 3 * sigma;
    let ewma = center,
      positive = 0,
      negative = 0;
    const series = x.slice(nr).map((v, i) => {
      ewma = 0.2 * v + 0.8 * ewma;
      positive = Math.max(0, positive + (v - center) / sigma - 0.5);
      negative = Math.min(0, negative + (v - center) / sigma + 0.5);
      const limit =
        3 * sigma * Math.sqrt((0.2 / 1.8) * (1 - 0.8 ** (2 * (i + 1))));
      return {
        index: nr + i + 1,
        value: v,
        ewma,
        low: center - limit,
        high: center + limit,
        positive,
        negative,
      };
    });
    const last = series.at(-1),
      outside = recent.filter((v) => v < low || v > high).length;
    const trend =
      Math.abs(delta) <= 1 / scale
        ? "permaneceu dentro da resolução de aquisição"
        : pct == null
          ? `variou ${delta.toFixed(3)} ${sensor.unidade}`
          : `${delta > 0 ? "subiu" : "caiu"} ${Math.abs(pct).toFixed(1)}%`;
    return {
      ...out,
      initial,
      final,
      pct,
      ci,
      center,
      low,
      high,
      outside,
      reference: nr,
      recent: recent.length,
      series: series.slice(-60),
      ewmaAlert: last.ewma < last.low || last.ewma > last.high,
      cusumAlert: Math.max(last.positive, -last.negative) > 5,
      text: `${sensor.nome}: a média das últimas ${recent.length} soldas ${trend} frente às ${nr} da referência (${initial.toFixed(3)} → ${final.toFixed(3)} ${sensor.unidade}). IC95% da diferença: ${ci.map((v) => v.toFixed(3)).join(" a ")} ${sensor.unidade}. ${outside} de ${recent.length} médias fora da faixa histórica.`,
    };
  });
  return {
    sensors,
    total: history.length,
    contexts: context.length,
    origin: target.recorded_at,
  };
}
