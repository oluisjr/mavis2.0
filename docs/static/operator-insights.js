/** Presentation only. Condition points describe measured deviations, not failure probability. */
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (v, low = 0, high = 1) => Math.max(low, Math.min(high, v));
export const subsystem = {
  CORRENTE: {
    name: "Corrente de soldagem",
    action: "Verifique a medição de corrente e, com a manutenção, as conexões do sistema de soldagem.",
  },
  VELOCIDADE: {
    name: "Avanço da chapa",
    action: "Confira o avanço da chapa e o sensor de velocidade.",
  },
  PRESSAO_SOLDA: {
    name: "Pressão de solda",
    action: "Confira a pressão de ar e as mangueiras da solda.",
  },
  PRESSAO_MARTELADOR: {
    name: "Martelador",
    action: "Confira o ar e o acionamento do martelador.",
  },
};
export function simpleChange(change, unit, noun = "média") {
  if (!change) return "Ainda faltam soldas para comparar.";
  const ci = change.ic95 ?? change.ic_delta;
  if (change.delta === 0 || change.direcao === "estavel")
    return `A ${noun} ficou estável.`;
  const amount = finite(change.percentual)
    ? `${number.format(Math.abs(change.percentual))}%`
    : `${number.format(Math.abs(change.delta))} ${unit}`;
  if (!ci || (ci[0] <= 0 && ci[1] >= 0))
    return `A ${noun} variou ${amount}. A mudança ainda precisa ser confirmada.`;
  return `A ${noun} ${change.delta > 0 ? "subiu" : "caiu"} ${amount}.`;
}
export function toneForScore(score) {
  if (!finite(score))
    return { tone: "unknown", label: "Sem avaliação", color: "#7a8b96" };
  const tone =
    score < 40
      ? "critical"
      : score < 65
        ? "warning"
        : score < 85
          ? "watch"
          : "good";
  const labels = {
    critical: "Verificar agora",
    warning: "Verificar",
    watch: "Acompanhar",
    good: "Dentro do padrão",
  };
  const colors = {
    critical: "#c34141",
    warning: "#c16c29",
    watch: "#a77a20",
    good: "#21836c",
  };
  return { tone, label: labels[tone], color: colors[tone] };
}
export function componentHealth(item, sensor) {
  const component = subsystem[sensor.id] ?? {
    name: sensor.nome,
    action: "Confira o sensor com a manutenção.",
  };
  const base = { ...component, sensor: sensor.id };
  if (
    !item ||
    !finite(item.media) ||
    !finite(item.referencias) ||
    item.referencias < 12 ||
    !finite(item.comparaveis) ||
    !(item.comparaveis > 0) ||
    !finite(item.fora) ||
    item.fora < 0 ||
    item.fora > item.comparaveis ||
    !finite(item.triagem?.pico) ||
    !finite(item.triagem?.limite_pico)
  )
    return {
      ...base,
      score: null,
      ...toneForScore(null),
      reason: "Ainda faltam soldas parecidas para avaliar.",
      action: "Continue coletando as próximas soldas.",
    };
  const outside = clamp(item.fora / item.comparaveis);
  const valid =
    item.graficos?.solda?.filter((p) => finite(p.valor)).length ??
    item.comparaveis;
  const run = valid > 0 ? clamp((item.triagem?.trecho ?? 0) / valid) : 0;
  const peak = item.triagem?.pico,
    limit = item.triagem?.limite_pico;
  const mean = item.tendencia_media,
    recent = item.por_solda;
  const reasons = [];
  let severity = 0,
    watch = false;
  const add = (value, reason) => {
    if (value > severity) {
      severity = value;
      reasons.unshift(reason);
    } else if (value > 0) reasons.push(reason);
  };
  add(
    clamp((outside - 0.15) / 0.7),
    `${number.format(outside * 100)}% das leituras saíram do padrão habitual.`,
  );
  if (run >= 0.5)
    add(
      clamp(run),
      "O sinal ficou fora do padrão por uma parte longa da solda.",
    );
  if (finite(peak) && finite(limit) && limit > 0 && peak > limit)
    add(
      clamp(peak / limit - 1),
      "Houve um pico acima do que vinha sendo registrado.",
    );
  if (mean && finite(mean.percentual)) {
    const ci = mean.ic95;
    if (ci && (ci[0] > 0 || ci[1] < 0))
      add(
        clamp((Math.abs(mean.percentual) - 2) / 18),
        simpleChange(mean, sensor.unidade),
      );
    else if (Math.abs(mean.percentual) >= 5) watch = true;
  }
  if (
    recent &&
    recent.direcao === "alta" &&
    (recent.percentual == null || recent.percentual >= 5)
  ) {
    if (recent.ic_delta?.[0] > 0) {
      const excess = finite(recent.percentual)
        ? clamp((recent.percentual - 5) / 100)
        : 0.5;
      add(
        0.35 + 0.65 * excess,
        "O sinal está oscilando mais nas últimas soldas.",
      );
    } else watch = true;
  }
  let score = Math.round(100 * (1 - severity));
  if (watch) score = Math.min(score, 84);
  const state = toneForScore(score);
  return {
    ...base,
    score,
    ...state,
    outside,
    run,
    reason:
      reasons[0] ??
      (watch
        ? "A leitura mudou, mas precisamos acompanhar mais soldas."
        : "As leituras ficaram próximas do padrão habitual."),
    action:
      state.tone === "good"
        ? "Continue acompanhando as próximas soldas."
        : watch && !severity
          ? "Acompanhe as próximas soldas. Se a mudança continuar, confira o sensor."
          : component.action,
  };
}
export function equipmentHealth(panel, sensors) {
  const components = sensors.map((s) =>
    componentHealth(panel.indicadores?.[s.id], s),
  );
  const measured = components.filter((c) => finite(c.score));
  const worst = measured.slice().sort((a, b) => a.score - b.score)[0];
  const partial = measured.length < components.length;
  const score =
    partial && (!worst || worst.score >= 85) ? null : (worst?.score ?? null);
  return {
    score,
    ...toneForScore(score),
    components,
    worst,
    available: measured.length,
    total: components.length,
    partial,
  };
}
export function recipeReading(sensor) {
  if (!sensor.series?.length)
    return `A média é ${number.format(sensor.mean)} ${sensor.unidade}. Ainda faltam soldas parecidas para avaliar uma mudança.`;
  const change = {
    delta: sensor.final - sensor.initial,
    percentual: sensor.pct,
    ic95: sensor.ci,
  };
  return `${simpleChange(change, sensor.unidade)} Nas últimas ${sensor.recent} soldas, ${sensor.outside} ficaram fora do padrão habitual.`;
}
