"""Estatística por receita e contexto, com referência temporal congelada.

Limites de controle descrevem o processo observado; não são especificações de
qualidade nem probabilidades de falha. Cada solda tem o mesmo peso na média.
"""
from __future__ import annotations

from math import ceil
import numpy as np
import pandas as pd

from . import config
from .weld_store import PROGRAM, WELD, TIME, COUNT, CONTEXT, OPTIONAL

VERSION = "recipe-spc-v2"
GROUP = [PROGRAM, *CONTEXT, *OPTIONAL]
MIN_RECIPE_PATTERN = 12
CONTEXT_PATTERN_SIZE = 30


def historical_pattern(group: pd.DataFrame, sensor: str, *, same_context=False) -> dict:
    """Descreve a distribuição das médias registradas de cada solda com curva."""
    values = (group.loc[group[COUNT].gt(0), sensor] / config.FATORES_ESCALA[sensor])
    valid = values.replace([np.inf, -np.inf], np.nan).dropna()
    minimum = CONTEXT_PATTERN_SIZE if same_context else MIN_RECIPE_PATTERN
    if len(valid) < minimum:
        return {"n": len(valid), "estado": "insuficiente"}
    sample = valid.iloc[:minimum] if same_context else valid
    low, center, high = np.quantile(sample, [.05, .5, .95])
    pattern = {"n": len(sample), "estado": "disponivel", "p05": float(low),
               "mediana": float(center), "p95": float(high)}
    if same_context:
        anchor = group.loc[sample.index]
        pattern.update(inicio=anchor[TIME].iloc[0].isoformat(), fim=anchor[TIME].iloc[-1].isoformat(),
                       soldas=anchor[WELD].astype(int).tolist())
    return pattern


def wilson(cases: int, total: int) -> list[float] | None:
    if not total:
        return None
    p, z = cases / total, 1.959963984540054
    denominator = 1 + z * z / total
    center = (p + z * z / (2 * total)) / denominator
    half = z * np.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / denominator
    return [float(max(0, center - half)), float(min(1, center + half))]


def difference_interval(reference, recent) -> list[float]:
    rng = np.random.default_rng(628)

    def resample(values):
        block = max(2, round(len(values) ** (1 / 3)))
        starts = rng.integers(len(values), size=(1000, ceil(len(values) / block)))
        positions = (starts[:, :, None] + np.arange(block)) % len(values)
        return values[positions.reshape(1000, -1)[:, :len(values)]].mean(axis=1)

    return np.quantile(resample(recent) - resample(reference), [.025, .975]).tolist()


def sensor_statistics(group: pd.DataFrame, sensor: str) -> dict:
    scale = config.FATORES_ESCALA[sensor]
    values = (group[sensor] / scale).replace([np.inf, -np.inf], np.nan).dropna()
    x = values.to_numpy(float)
    n = len(x)
    if not n:
        return {"n": 0, "estado": "insuficiente", "texto": "Não há medições válidas."}
    mean, sd = float(x.mean()), float(x.std(ddof=1)) if n > 1 else None
    result = {"n": n, "media": mean, "mediana": float(np.median(x)),
              "desvio_padrao": sd, "cv_percentual": sd / abs(mean) * 100 if sd is not None and abs(mean) >= 1 / scale else None,
              "p05": float(np.quantile(x, .05)), "p95": float(np.quantile(x, .95)),
              "iqr": float(np.quantile(x, .75) - np.quantile(x, .25)), "estado": "insuficiente"}
    name = config.NOMES_SENSORES[sensor].split(" (")[0]
    if n < 40:
        result["texto"] = f"{name}: média de {mean:.3f} em {n} soldas. A comparação temporal exige ao menos 40 soldas neste contexto."
        return result
    nr = min(100, int(n * .7))
    baseline, recent = x[:nr], x[-min(30, n - nr):]
    center = float(np.median(baseline))
    # A resolução de aquisição impede divisão por zero em sinais constantes.
    sigma = max(float(np.median(np.abs(baseline - center))) * 1.4826, .5 / scale)
    low, high = center - 3 * sigma, center + 3 * sigma
    ewma, upper_sum, lower_sum = center, 0., 0.
    ewma_signal = cusum_signal = False
    sequence = []
    # Todos os pontos monitorados são posteriores à referência congelada.
    monitored = x[nr:]
    for step, value in enumerate(monitored, 1):
        ewma = .2 * value + .8 * ewma
        limit = 3 * sigma * np.sqrt(.2 / 1.8 * (1 - .8 ** (2 * step)))
        z = (value - center) / sigma
        upper_sum = max(0., upper_sum + z - .5)
        lower_sum = min(0., lower_sum + z + .5)
        ewma_signal, cusum_signal = abs(ewma - center) > limit, max(upper_sum, -lower_sum) > 5
        sequence.append({"media": float(value), "ewma": float(ewma), "limite_ewma": float(limit),
                         "cusum_positivo": float(upper_sum), "cusum_negativo": float(lower_sum)})
    initial, final = float(baseline.mean()), float(recent.mean())
    delta = final - initial
    pct = delta / abs(initial) * 100 if abs(initial) >= 1 / scale else None
    ci = difference_interval(baseline, recent)
    cases = int(((recent < low) | (recent > high)).sum())
    changed = (ci[0] > 1 / scale or ci[1] < -1 / scale)
    state = "desvio" if cases or ewma_signal or cusum_signal else "estavel"
    trend = f"{'subiu' if delta > 0 else 'caiu'} {abs(pct):.1f}%" if pct is not None else f"variou {delta:+.3f} na unidade do sensor"
    if abs(delta) <= 1 / scale:
        trend = "permaneceu dentro da resolução de aquisição"
    text = (f"{name}: a média das últimas {len(recent)} soldas {trend} frente às {nr} soldas da referência "
            f"({initial:.3f} → {final:.3f}). IC95% da diferença: {ci[0]:+.3f} a {ci[1]:+.3f}. "
            f"{cases} de {len(recent)} médias estão fora da faixa histórica {low:.3f} a {high:.3f}.")
    if not changed:
        text += " A comparação não sustenta uma mudança além da resolução do sensor."
    result.update(estado=state, referencia_n=nr, recentes_n=len(recent), media_referencia=initial,
                  media_recente=final, delta=delta, percentual=pct, ic95_delta=ci,
                  mudanca_sustentada=changed, centro=center, sigma_robusto=sigma,
                  limite_inferior=low, limite_superior=high, fora=cases,
                  frequencia_fora=cases / len(recent), ic95_frequencia=wilson(cases, len(recent)),
                  ewma_alerta=bool(ewma_signal), cusum_alerta=bool(cusum_signal),
                  desvio_padronizado_ultima=float((x[-1] - center) / sigma),
                  serie=sequence[-60:], texto=text,
                  acao=(config.BASE_CONHECIMENTO_CAUSA_RAIZ.get(sensor, {}).get("acoes_recomendadas", [])
                        if state == "desvio" else []))
    return result


def analyze(summaries: pd.DataFrame, sensors=None) -> dict:
    sensors = sensors or [s for s in config.NOMES_SENSORES if s not in config.SENSORES_INDISPONIVEIS]
    data = summaries.sort_values([TIME, WELD], kind="stable").reset_index(drop=True)
    recipes = []
    for recipe, recipe_rows in data.groupby(PROGRAM, sort=True):
        contexts = []
        for key, group in recipe_rows.groupby(GROUP[1:], dropna=False, sort=True):
            context = {col: None if pd.isna(v) else float(v) for col, v in zip(GROUP[1:], key)}
            complete = all(value is not None and np.isfinite(value) for value in context.values())
            contexts.append({"contexto": context, "soldas": len(group), "com_curva": int(group[COUNT].gt(0).sum()),
                             "inicio": group[TIME].min().isoformat(), "fim": group[TIME].max().isoformat(),
                             "ultima_solda": int(group.iloc[-1][WELD]),
                             "padrao_historico": {s: historical_pattern(group, s, same_context=True)
                                                  for s in sensors} if complete else {},
                             "sensores": {s: sensor_statistics(group, s) for s in sensors}})
        contexts.sort(key=lambda c: c["fim"], reverse=True)
        recipes.append({"receita": int(recipe), "soldas": len(recipe_rows),
                        "medias": {s: float(recipe_rows[s].mean() / config.FATORES_ESCALA[s]) for s in sensors},
                        "faixa_geral": {s: historical_pattern(recipe_rows, s) for s in sensors},
                        "contextos": contexts})
    return {"versao": VERSION, "soldas": len(data), "receitas": recipes,
            "metodo": "Média das médias por solda, sem ponderar pelo número de pontos. Referência: primeiras 70% das soldas (máximo 100); monitoramento posterior; comparação com até 30 últimas. Contexto: receita, materiais, MeasP, espessuras e larguras. Bootstrap circular em blocos, 1.000 reamostragens. EWMA λ=0,2/L=3; CUSUM k=0,5/h=5; escala robusta MAD, piso de meia unidade de aquisição.",
            "limites": "Faixas históricas de processo, sem limites de especificação: Cpk/Ppk e aprovação da solda não são calculados. Frequência fora da faixa não é probabilidade de parada. IC de Wilson é descritivo; dependência temporal pode reduzir a amostra efetiva. Sinais de controle exigem avaliação de estabilidade; recomendações são verificações técnicas, sem causa confirmada."}
