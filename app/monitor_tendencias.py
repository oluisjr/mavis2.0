"""Visualização de pontos originais e triagem de oscilações obtidas da curva."""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import config, indicadores, weld_analysis
from .weld_store import CONTEXT, COUNT, POINT, PROGRAM, TIME, WELD, Historico

PERIODOS = ("dia", "mes", "ano")
MINIMO_POR_SOLDA = weld_analysis.MIN_REFERENCE + 1
LIMIAR_PCT = 5.0
ANTERIORES_NO_MAPA = 18


def comparaveis(dados: pd.DataFrame, alvo: pd.Series) -> pd.DataFrame:
    anteriores = dados[COUNT].gt(0) & dados[TIME].lt(alvo[TIME])
    for campo in (PROGRAM, *CONTEXT):
        anteriores &= dados[campo].eq(alvo[campo])
    return dados.loc[anteriores]


def mapa_curvas(historico: Historico, numero: int, sensor: str) -> dict:
    """Monta as curvas originais e um relevo com uma referência anterior à janela exibida."""
    alvo = historico.resumos.loc[numero]
    receita = int(alvo[PROGRAM])
    dados = historico.soldas(receita)
    anteriores = comparaveis(dados, alvo)
    recentes = anteriores.tail(ANTERIORES_NO_MAPA)
    elegiveis = anteriores.loc[anteriores[sensor].notna()]
    minimo = weld_analysis.MIN_REFERENCE
    janela = recentes.iloc[:0]
    referencias = elegiveis.iloc[:0]
    if len(elegiveis) > minimo:
        limite = elegiveis.iloc[minimo - 1][TIME]
        janela = recentes.loc[recentes[TIME].gt(limite) & recentes[sensor].notna()]
        if not janela.empty:
            referencias = elegiveis.loc[elegiveis[TIME].lt(janela[TIME].iloc[0])].tail(indicadores.JANELA_REFERENCIA)
    ids_curvas = [*recentes.index, numero]
    selecao = dados.loc[dados.index.isin([*ids_curvas, *referencias.index])]
    pontos = historico.pontos(receita, selecao)
    exibidos = pontos.loc[pontos[WELD].isin(ids_curvas)].copy()
    exibidos["oscilacao"] = weld_analysis.residuos_locais(exibidos[sensor], exibidos[WELD])
    curvas = [
        {"id": int(weld), "datahora": grupo[TIME].iloc[0].isoformat(),
         "pontos": [int(p) for p in grupo[POINT]], "valores": [indicadores.numero(v) for v in grupo[sensor]],
         "oscilacoes": [indicadores.numero(v) for v in grupo["oscilacao"]]}
        for weld, grupo in exibidos.groupby(WELD, sort=False)
    ]
    relevo = None
    if len(referencias) >= minimo and curvas and curvas[-1]["id"] == numero:
        # Os registros da malha ficam inteiramente depois dos registros da referência.
        por_ponto = pontos.loc[pontos[WELD].isin(referencias.index)].groupby(POINT)[sensor]
        mediana = por_ponto.median().where(por_ponto.count().ge(minimo))
        grade = pontos.loc[pontos[WELD].isin([*janela.index, numero])].pivot(index=WELD, columns=POINT, values=sensor)
        grade = grade.reindex(index=[*janela.index, numero], columns=curvas[-1]["pontos"])
        grade = grade.subtract(mediana.reindex(grade.columns), axis=1)
        validos = grade.notna().to_numpy()
        tem_face = (validos[:-1, :-1] & validos[1:, :-1] & validos[:-1, 1:] & validos[1:, 1:]).any()
        if tem_face and validos[-1].any():
            relevo = {
                "referencias": len(referencias),
                "pontos": curvas[-1]["pontos"],
                "curvas": [{"id": int(weld), "desvios": [indicadores.numero(v) for v in valores]}
                           for weld, valores in zip(grade.index, grade.to_numpy())],
            }
    return {"selecionada": numero, "curvas": curvas, "relevo": relevo}


def oscilacoes(dados: pd.DataFrame, sensor: str) -> pd.DataFrame:
    divisor = config.FATORES_ESCALA[sensor]
    p99 = f"{sensor}__pico99"
    maximo = f"{sensor}__pico_max"
    campos = dados.reindex(columns=[TIME, WELD, p99, maximo]).rename(columns={p99: "p99", maximo: "maximo"})
    campos[["p99", "maximo"]] = campos[["p99", "maximo"]].replace([np.inf, -np.inf], np.nan) / divisor
    return campos


def historico_periodo(oscilacao: pd.DataFrame, periodo: str) -> list[dict]:
    if oscilacao.empty:
        return []
    chaves = oscilacao[TIME].dt.to_period(indicadores.PERIODOS[periodo])
    grupos = oscilacao.groupby(chaves)
    calendario = pd.period_range(chaves.min(), chaves.max(), freq=indicadores.PERIODOS[periodo])
    amostras = pd.DataFrame({
        "p90": grupos["p99"].quantile(.90),
        "pico": grupos["maximo"].max(),
        "validas": grupos["p99"].count(),
    }).reindex(calendario)
    com_pico = oscilacao.loc[oscilacao["maximo"].notna()]
    indices_picos = com_pico["maximo"].groupby(chaves.loc[com_pico.index]).idxmax()
    amostras["solda"] = oscilacao[WELD].reindex(indices_picos.to_numpy()).set_axis(indices_picos.index)
    return [
        {"inicio": data, "p90": indicadores.numero(p90), "pico": indicadores.numero(pico),
         "validas": indicadores.inteiro(validas) or 0, "solda_pico": indicadores.inteiro(solda)}
        for data, (p90, pico, validas, solda) in
        zip(calendario.start_time.strftime("%Y-%m-%d"), amostras.itertuples(index=False, name=None))
    ]


def medianas_bootstrap(valores: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Reamostra blocos circulares para preservar dependência entre registros próximos."""
    n = len(valores)
    bloco = max(2, round(n ** (1 / 3)))
    inicios = rng.integers(n, size=(500, (n + bloco - 1) // bloco))
    indices = (inicios[:, :, None] + np.arange(bloco)[None, None, :]) % n
    return np.median(valores[indices.reshape(500, -1)[:, :n]], axis=1)


def analisar_tendencia(serie: pd.Series, sensor: str, por_solda: bool = False) -> dict | None:
    minimo = MINIMO_POR_SOLDA if por_solda else 8
    validos = serie.dropna()
    mudanca = indicadores.comparar_janelas(validos, sensor, minimo)
    if not mudanca:
        return None
    # Uma razão percentual sobre um sinal menor que a resolução amplifica arredondamentos.
    if abs(mudanca["inicial"]) < 1 / config.FATORES_ESCALA[sensor]:
        mudanca["percentual"] = None
    n = mudanca["intervalos"]
    mudanca["validos"] = len(validos)
    mudanca["ic_delta"] = None
    if n >= 4:
        rng = np.random.default_rng(628)
        inicio = medianas_bootstrap(validos.iloc[:n].to_numpy(), rng)
        fim = medianas_bootstrap(validos.iloc[-n:].to_numpy(), rng)
        mudanca["ic_delta"] = np.quantile(fim - inicio, [.025, .975]).tolist()
    if por_solda:
        posicoes = validos.index.to_numpy()
        distancia = float(np.median(posicoes[-n:]) - np.median(posicoes[:n]))
        taxa = mudanca["percentual"]
        mudanca["por_solda"] = taxa / distancia if taxa is not None else None
        mudanca["delta_por_solda"] = mudanca["delta"] / distancia
    return mudanca


def acima_do_limite(mudanca: dict | None) -> bool:
    return bool(mudanca and mudanca["direcao"] == "alta" and (
        mudanca["percentual"] is None or mudanca["percentual"] >= LIMIAR_PCT
    ))


def triagem(
    global_: dict | None, recente: dict | None, picos: pd.Series, sensor: str,
    perfil: dict | None = None,
) -> dict:
    motivos = [nome for nome, medida in (("Oscilação global", global_), ("Oscilação entre soldas", recente))
               if acima_do_limite(medida) and medida["ic_delta"] and medida["ic_delta"][0] > 0]
    ultimo = indicadores.numero(picos.iloc[-1]) if len(picos) else None
    anteriores = picos.iloc[:-1].dropna()
    trecho = perfil["maior_trecho"] if perfil and perfil["comparaveis"] else 0
    validade = perfil["validos"] if perfil else 0
    limite = None
    if len(anteriores) >= weld_analysis.MIN_REFERENCE:
        escala = max(.5 / config.FATORES_ESCALA[sensor], (anteriores.quantile(.75) - anteriores.quantile(.25)) / 1.349)
        limite = float(max(anteriores.quantile(.95), anteriores.median() + weld_analysis.EVIDENCE_THRESHOLD * escala))
    if motivos:
        estado = "elevada"
    elif limite is not None and ultimo is not None and ultimo > limite:
        estado, motivos = "pico", ["Pico acima da faixa robusta das curvas anteriores"]
    elif trecho and validade and trecho >= .50 * validade:
        estado, motivos = "perfil", ["Deslocamento sustentado no perfil da curva"]
    elif acima_do_limite(global_) or acima_do_limite(recente):
        estado, motivos = "atencao", ["Aumento observado com incerteza na comparação"]
    elif (not global_ or not recente or not global_["ic_delta"] or not recente["ic_delta"] or
          limite is None or ultimo is None):
        estado = "insuficiente"
    elif any(medida["ic_delta"][1] > max(1 / config.FATORES_ESCALA[sensor], .05 * abs(medida["inicial"]))
             for medida in (global_, recente)):
        estado, motivos = "atencao", ["A variação histórica deixa a tendência inconclusiva"]
    else:
        estado = "normal"
    return {"estado": estado, "motivos": motivos, "pico": ultimo, "limite_pico": limite, "trecho": trecho}


def montar(
    historico: Historico, dados: pd.DataFrame, sensores: tuple[str, ...], numero: int | None = None,
) -> dict:
    curvas = dados.loc[dados[COUNT].gt(0)]
    alvo = curvas.loc[numero] if numero is not None else (curvas.iloc[-1] if not curvas.empty else None)
    opcoes = curvas.tail(20).iloc[::-1]
    if alvo is not None and alvo[WELD] not in opcoes.index:
        opcoes = pd.concat([curvas.loc[[alvo[WELD]]], opcoes])
    selecionada = None
    perfis = {}
    recentes = curvas.iloc[:0]
    if alvo is not None:
        historicas = comparaveis(dados, alvo).tail(indicadores.JANELA_REFERENCIA)
        recentes = pd.concat([historicas, curvas.loc[[alvo[WELD]]]])
        perfil = indicadores.analisar_sensores(historico, int(alvo[WELD]), sensores)
        selecionada = perfil["solda"]
        perfis = perfil["sensores"]

    misto = dados[PROGRAM].nunique() > 1
    indicadores_painel = {}
    for sensor in sensores:
        oscilacao = oscilacoes(curvas, sensor)
        periodos = {p: historico_periodo(oscilacao, p) for p in PERIODOS}
        dias = pd.Series([item["p90"] for item in periodos["dia"]], dtype=float)
        global_ = analisar_tendencia(dias, sensor) if not misto else None
        recente = oscilacoes(recentes, sensor).reset_index(drop=True)
        por_solda = analisar_tendencia(recente["p99"], sensor, por_solda=True)
        perfil = perfis.get(sensor, {})
        estatisticas = perfil.get("estatisticas")
        indicadores_painel[sensor] = {
            "graficos": {"solda": perfil.get("curva", []), **periodos},
            "global": global_, "por_solda": por_solda,
            "referencias": perfil.get("referencias", 0),
            "fora": (estatisticas or {}).get("fora"),
            "comparaveis": (estatisticas or {}).get("comparaveis"),
            "triagem": triagem(global_, por_solda, recente["maximo"], sensor, estatisticas),
        }
    return {
        "soldas": len(dados), "com_curva": len(curvas), "comparaveis": len(recentes),
        "selecionada": selecionada, "opcoes": [indicadores.registro(row) for _, row in opcoes.iterrows()],
        "receitas_mistas": misto, "indicadores": indicadores_painel,
        "picos_disponiveis": any(f"{sensor}__pico99" in curvas for sensor in sensores),
    }
