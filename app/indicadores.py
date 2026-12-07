"""Tendências por período e evidências de cada curva."""
from __future__ import annotations

from itertools import groupby
from math import ceil

import numpy as np
import pandas as pd

from . import config, weld_analysis
from .weld_store import CONTEXT, COUNT, PROGRAM, SOURCE, TIME, WELD, Historico

PERIODOS = {"dia": "D", "semana": "W-SUN", "mes": "M", "ano": "Y"}
JANELA_REFERENCIA = 30


def numero(valor) -> float | None:
    return float(valor) if pd.notna(valor) and np.isfinite(valor) else None


def inteiro(valor) -> int | None:
    return int(valor) if pd.notna(valor) else None


def registro(solda: pd.Series) -> dict:
    return {
        "id": int(solda[WELD]),
        "receita": int(solda[PROGRAM]),
        "datahora": solda[TIME].isoformat(),
        "entrada": inteiro(solda["code ENTRY"]),
        "saida": inteiro(solda["code EXIT"]),
        "measp": inteiro(solda["MeasP"]),
        "pontos": int(solda[COUNT]),
        "origem": solda[SOURCE],
    }


def direcao(delta: float, sensor: str) -> str:
    passo = 1 / config.FATORES_ESCALA[sensor]
    if abs(delta) <= passo + 1e-12:
        return "estavel"
    return "alta" if delta > 0 else "queda"


def comparar_janelas(valores: pd.Series, sensor: str, minimo: int = 4) -> dict | None:
    validos = valores.replace([np.inf, -np.inf], np.nan).dropna()
    if len(validos) < minimo:
        return None
    janela = max(2, ceil(len(validos) * .20))
    inicial = float(validos.iloc[:janela].median())
    final = float(validos.iloc[-janela:].median())
    delta = final - inicial
    return {
        "inicial": inicial, "final": final, "delta": delta,
        "percentual": delta / abs(inicial) * 100 if abs(inicial) > 1e-9 else None,
        "intervalos": janela, "direcao": direcao(delta, sensor),
    }


def tendencia(dados: pd.DataFrame, sensor: str, periodo: str, metrica: str) -> dict:
    coluna = sensor if metrica == "nivel" else f"{sensor}__faixa90"
    faixa = dados[coluna].replace([np.inf, -np.inf], np.nan) / config.FATORES_ESCALA[sensor]
    serie = []
    if not dados.empty:
        intervalos = dados[TIME].dt.to_period(PERIODOS[periodo])
        grupos = faixa.groupby(intervalos)
        estatisticas = grupos.quantile([.05, .50, .95]).unstack()
        estatisticas["soldas"] = grupos.size()
        estatisticas["validas"] = grupos.count()
        # Intervalos sem coleta aparecem como lacunas no gráfico.
        calendario = pd.period_range(intervalos.min(), intervalos.max(), freq=PERIODOS[periodo])
        estatisticas = estatisticas.reindex(calendario)
        inicio = calendario.start_time.strftime("%Y-%m-%d")
        fim = calendario.end_time.strftime("%Y-%m-%d")
        valores = estatisticas[[.05, .50, .95, "soldas", "validas"]].itertuples(index=False, name=None)
        for primeira_data, ultima_data, (p05, mediana, p95, total, validas) in zip(inicio, fim, valores):
            serie.append({
                "inicio": primeira_data, "fim": ultima_data,
                "p05": numero(p05), "mediana": numero(mediana), "p95": numero(p95),
                "soldas": inteiro(total) or 0, "validas": inteiro(validas) or 0,
            })

    medianas = estatisticas[.50].dropna() if serie else pd.Series(dtype=float)
    receitas_mistas = dados[PROGRAM].nunique() > 1
    mudanca = comparar_janelas(medianas, sensor) if not receitas_mistas else None
    return {
        "serie": serie, "soldas": len(dados), "com_curva": int(dados[COUNT].gt(0).sum()),
        "validas": int(faixa.notna().sum()), "mediana": numero(faixa.median()) if not dados.empty else None,
        "mudanca": mudanca, "receitas_mistas": receitas_mistas,
    }


def trechos_fora(perfil: pd.DataFrame) -> tuple[list[dict], int, int]:
    if "Referência P95" not in perfil:
        return [], 0, 0
    valores = perfil["Solda selecionada"]
    inferior, superior = perfil["Referência P05"], perfil["Referência P95"]
    comparaveis = valores.notna() & inferior.notna() & superior.notna()
    partes = []
    fora = 0
    sinal = valores.gt(superior).astype(int) - valores.lt(inferior).astype(int)
    for direcao, pontos in groupby(sinal.items(), key=lambda item: item[1]):
        if direcao == 0:
            continue
        ids = [ponto for ponto, _ in pontos]
        for _, trecho in groupby(enumerate(ids), key=lambda item: item[1] - item[0]):
            bloco = [ponto for _, ponto in trecho]
            limite = superior if direcao > 0 else inferior
            distancia = (valores.loc[bloco] - limite.loc[bloco]).abs()
            partes.append({
                "inicio": int(bloco[0]), "fim": int(bloco[-1]), "pontos": len(bloco),
                "direcao": "Acima" if direcao > 0 else "Abaixo",
                "afastamento": float(distancia.max()),
            })
            fora += len(bloco)
    return partes, fora, int(comparaveis.sum())


def tendencia_no_ciclo(valores: pd.Series, sensor: str) -> dict | None:
    """Compara as medianas dos terços da sequência original de pontos."""
    if len(valores) < 12:
        return None
    trechos = []
    for indices in np.array_split(np.arange(len(valores)), 3):
        trecho = valores.iloc[indices]
        if trecho.notna().sum() < 4:
            return None
        trechos.append({
            "inicio": int(trecho.index[0]), "fim": int(trecho.index[-1]),
            "mediana": float(trecho.median()),
        })
    inicio, meio, fim = (trecho["mediana"] for trecho in trechos)
    primeira, segunda = direcao(meio - inicio, sensor), direcao(fim - meio, sensor)
    if primeira == "alta" and segunda == "queda":
        forma = "sobe_recua"
    elif primeira == "queda" and segunda == "alta":
        forma = "cai_recupera"
    else:
        forma = segunda if primeira == "estavel" else primeira
    return {"trechos": trechos, "forma": forma}


def tendencia_entre_soldas(pontos: pd.DataFrame, identificador: int, sensor: str) -> dict:
    """Uma mediana e uma amplitude por curva, na ordem em que foram registradas."""
    grupos = pontos.groupby(WELD, sort=False)
    medidas = grupos[sensor].quantile([.05, .50, .95]).unstack()
    medidas["amplitude"] = medidas[.95] - medidas[.05]
    medidas["datahora"] = grupos[TIME].first()
    validas = medidas.loc[grupos[sensor].count().ge(weld_analysis.MIN_POINTS) & medidas[.50].notna()]
    atual_valida = identificador in validas.index
    n_anteriores = len(validas) - int(atual_valida)
    minimo = weld_analysis.MIN_REFERENCE + 1
    return {
        "anteriores": n_anteriores,
        "serie": [
            {"id": int(weld), "datahora": linha["datahora"].isoformat(),
             "mediana": numero(linha[.50]), "amplitude": numero(linha["amplitude"]),
             "selecionada": int(weld) == identificador}
            for weld, linha in validas.iterrows()
        ],
        "patamar": comparar_janelas(validas[.50], sensor, minimo) if atual_valida else None,
        "amplitude": comparar_janelas(validas["amplitude"], sensor, minimo) if atual_valida else None,
    }


def dados_curva(pontos: pd.DataFrame, identificador: int, sensor: str, atributos: pd.Series) -> dict:
    perfil, n_ref = weld_analysis.perfil_com_referencia(pontos, identificador, sensor, JANELA_REFERENCIA)
    curva = [
        {
            "ponto": int(posicao), "valor": numero(linha["Solda selecionada"]),
            "p05": numero(linha.get("Referência P05")), "mediana": numero(linha.get("Referência P50")),
            "p95": numero(linha.get("Referência P95")),
        }
        for posicao, linha in perfil.iterrows()
    ]
    valores = perfil["Solda selecionada"]
    trechos, fora, comparaveis = trechos_fora(perfil)
    return {
        "curva": curva, "referencias": n_ref, "trechos": trechos,
        "ciclo": tendencia_no_ciclo(valores, sensor),
        "sequencia": tendencia_entre_soldas(pontos, identificador, sensor),
        "estatisticas": {
            "validos": int(valores.notna().sum()), "minimo": numero(valores.min()),
            "maximo": numero(valores.max()),
            **{nome: numero(atributos[f"{sensor}__{nome}"])
               for nome in ("mediana", "faixa90", "passo95", "pico99")},
            "fora": fora, "comparaveis": comparaveis,
            "maior_trecho": max((trecho["pontos"] for trecho in trechos), default=0),
        },
    }


def analisar_sensores(historico: Historico, identificador: int, sensores: tuple[str, ...]) -> dict:
    alvo = historico.resumos.loc[identificador]
    resumo = registro(alvo)
    resumo.update({
        "espessura_entrada": numero(alvo["THICKN_ENTRY"]),
        "espessura_saida": numero(alvo["THICKN_EXIT"]),
        "largura_entrada": numero(alvo["WIDTH ENTRY"]),
        "largura_saida": numero(alvo["WIDTH EXIT"]),
    })
    perfis = {
        sensor: {
            "media": numero(alvo[sensor] / config.FATORES_ESCALA[sensor]),
            "curva": [], "referencias": 0, "estatisticas": None, "trechos": [],
            "ciclo": None, "sequencia": None,
        }
        for sensor in sensores
    }
    if resumo["pontos"] and sensores:
        similares = historico.soldas(resumo["receita"], resumo["entrada"], resumo["saida"])
        anteriores = similares.loc[
            similares["MeasP"].eq(alvo["MeasP"]) & similares[COUNT].gt(0) & similares[TIME].lt(alvo[TIME])
        ]
        referencias = {s: anteriores.loc[anteriores[s].notna()].tail(JANELA_REFERENCIA) for s in sensores}
        uniao = pd.concat([historico.resumos.loc[[identificador]], *referencias.values()])
        pontos = historico.pontos(resumo["receita"], uniao.loc[~uniao.index.duplicated()])
        alvo_pontos = pontos.loc[pontos[WELD].eq(identificador)]
        if not alvo_pontos.empty:
            atributos = weld_analysis.caracteristicas_por_solda(alvo_pontos, sensores).iloc[0]
            for sensor, historicas in referencias.items():
                subconjunto = pontos.loc[pontos[WELD].isin(historicas.index) | pontos[WELD].eq(identificador)]
                perfis[sensor].update(dados_curva(subconjunto, identificador, sensor, atributos))
    return {"solda": resumo, "sensores": perfis}


def analisar_solda(historico: Historico, identificador: int, sensor: str) -> dict:
    painel = analisar_sensores(historico, identificador, (sensor,))
    solda = painel["solda"]
    perfil = painel["sensores"][sensor]
    dados = historico.soldas(receita=solda["receita"])
    return {
        "solda": {**solda, "media": perfil.pop("media")}, **perfil,
        "global": {metrica: tendencia(dados, sensor, "mes", metrica) for metrica in ("nivel", "oscilacao")},
    }
