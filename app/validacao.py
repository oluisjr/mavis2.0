"""Reprodução cronológica de avisos e parada registrada no turno seguinte."""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

import numpy as np
import openpyxl
import pandas as pd

from . import config, weld_analysis
from .weld_store import CONTEXT, COUNT, PROGRAM, SENSORS, TIME, WELD

HORIZONTE_HORAS = 8
N_JANELA = 8
MIN_SOLDAS = 3
LINHA = "LZG1"
COMPONENTES_SOLDADORA = frozenset(f"{codigo:03d}" for codigo in range(75, 85))
METRICAS_CURVA = ("faixa90", "pico99", "pico_max")


def ler_paradas(caminho: Path) -> tuple[list, list]:
    livro = openpyxl.load_workbook(caminho, read_only=True, data_only=True)
    try:
        aba = livro.active
        aba.reset_dimensions()
        linhas = iter(aba.values)
        colunas = {str(nome).strip(): i for i, nome in enumerate(next(linhas, ()))}
        campos = ("Dt. Início (PE)", "Dt. Fim (PE)", "Equipamento (PE)", "Componente (PE)",
                  "Desc. Motivo Parada (PE)", "Desc. Un. Resp. (PE)", "Parada Esperada (PE)")
        if not all(campo in colunas for campo in campos):
            raise ValueError("A planilha de paradas não tem as colunas esperadas do apontamento.")
        todas, alvo = [], []
        for linha in linhas:
            if len(linha) <= max(colunas[campo] for campo in campos):
                continue
            ini, fim, equipamento, componente, motivo, responsavel, esperada = (
                linha[colunas[campo]] for campo in campos
            )
            if (str(equipamento).strip().upper() != LINHA or not isinstance(ini, datetime) or
                    not isinstance(fim, datetime) or fim <= ini):
                continue
            intervalo = (pd.Timestamp(ini), pd.Timestamp(fim))
            todas.append(intervalo)
            if (str(componente).strip()[:3] in COMPONENTES_SOLDADORA and
                    "CORRETIVA" in str(motivo).upper() and
                    str(responsavel).strip().upper().startswith("ME-") and
                    str(esperada).strip().upper() in {"NAO", "NÃO"}):
                alvo.append(intervalo)
        episodios: list[tuple] = []
        for ini, fim in sorted(alvo):
            if episodios and ini <= episodios[-1][1] + pd.Timedelta(seconds=1):
                ultimo = episodios[-1]
                episodios[-1] = (ultimo[0], max(ultimo[1], fim))
            else:
                episodios.append((ini, fim))
        return todas, episodios
    finally:
        livro.close()


def pontuar(soldas: pd.DataFrame) -> pd.DataFrame:
    """Normaliza cada solda exclusivamente contra as 48 anteriores do mesmo contexto."""
    sensores = tuple(s for s in SENSORS if s not in config.SENSORES_INDISPONIVEIS)
    curvas = [f"{sensor}__{metrica}" for sensor in sensores for metrica in METRICAS_CURVA]
    colunas = [*sensores, *curvas]
    dados = soldas.loc[soldas[COUNT].gt(0)].sort_values([TIME, WELD], kind="stable").reset_index(drop=True)
    medidas = dados[colunas].apply(pd.to_numeric, errors="coerce").replace([np.inf, -np.inf], np.nan)
    saida = dados[[TIME, WELD]].assign(media=np.nan, curvas=np.nan)
    if not sensores:
        return saida.iloc[:0]
    contextos = dados.groupby([PROGRAM, *CONTEXT], sort=False, dropna=True).indices
    for posicoes in contextos.values():
        if len(posicoes) <= weld_analysis.MIN_REFERENCE:
            continue
        bloco = medidas.iloc[posicoes]
        horas = dados[TIME].iloc[posicoes].to_numpy()
        anteriores = horas.searchsorted(horas, side="left")
        janela = bloco.shift().rolling(weld_analysis.REFERENCE_WINDOW, min_periods=weld_analysis.MIN_REFERENCE)
        centro = janela.median().to_numpy()[anteriores]
        escala = ((janela.quantile(.75) - janela.quantile(.25)) / 1.349).to_numpy()[anteriores]
        desvio = (bloco.to_numpy() - centro) / np.maximum(.5, escala)
        corte = len(sensores)
        saida.loc[posicoes, "media"] = np.fmax.reduce(np.abs(desvio[:, :corte]), axis=1)
        saida.loc[posicoes, "curvas"] = np.fmax.reduce(np.maximum(0, desvio[:, corte:]), axis=1)
    return saida.dropna().reset_index(drop=True)


def frequencia(acertos: int, total: int) -> dict:
    if not total:
        return {"casos": acertos, "total": total, "valor": None, "ic95": None}
    p = acertos / total
    z = 1.959963984540054
    ajuste = 1 + z * z / total
    centro = (p + z * z / (2 * total)) / ajuste
    raio = z * np.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / ajuste
    return {"casos": acertos, "total": total, "valor": p, "ic95": [max(0, centro - raio), min(1, centro + raio)]}


def avaliar(treino: pd.DataFrame, teste: pd.DataFrame, modelo: str) -> dict | None:
    controles = treino.loc[~treino["evento"], modelo]
    if len(controles) < 20 or teste.empty:
        return None
    limiar = float(controles.quantile(.90))
    treino_alerta = treino[modelo].gt(limiar)
    alerta = teste[modelo].gt(limiar)
    evento = teste["evento"]
    acerto = alerta & evento
    uteis = acerto & teste["horas"].ge(.5)
    precalibrada = [
        (int(treino.loc[treino_alerta.eq(estado), "evento"].sum()) + .5) /
        (int(treino_alerta.eq(estado).sum()) + 1) for estado in (False, True)
    ]
    prob = np.where(alerta, precalibrada[1], precalibrada[0])
    n_pos = int(evento.sum())
    n_neg = len(teste) - n_pos
    auc = None
    if n_pos and n_neg:
        ranks = teste[modelo].rank(method="average")
        auc = float((ranks.loc[evento].sum() - n_pos * (n_pos + 1) / 2) / (n_pos * n_neg))
    return {
        "limiar": limiar,
        "calibracao_com_aviso": frequencia(int((treino_alerta & treino["evento"]).sum()), int(treino_alerta.sum())),
        "calibracao_sem_aviso": frequencia(int((~treino_alerta & treino["evento"]).sum()), int((~treino_alerta).sum())),
        "com_aviso": frequencia(int(acerto.sum()), int(alerta.sum())),
        "sem_aviso": frequencia(int((~alerta & evento).sum()), int((~alerta).sum())),
        "antecipadas": frequencia(int(uteis.sum()), n_pos),
        "avisos_sem_registro_por_100": 100 * int((alerta & ~evento).sum()) / len(teste),
        "antecedencia_horas": float(teste.loc[acerto, "horas"].median()) if acerto.any() else None,
        "auc_roc": auc,
        "brier": float(np.mean((prob - evento.to_numpy(dtype=float)) ** 2)),
    }


def validar(soldas: pd.DataFrame, caminho: Path) -> dict:
    todas, episodios = ler_paradas(caminho)
    identificacao = {"linha": LINHA, "episodios": len(episodios), "horizonte_horas": HORIZONTE_HORAS}
    if not todas:
        return {**identificacao, "estado": "sem_registros"}
    duracao = pd.Timedelta(hours=HORIZONTE_HORAS)
    inicio, fim = min(i for i, _ in todas), max(f for _, f in todas)
    pontos = pontuar(soldas.loc[soldas[TIME].lt(fim)])
    origens = pd.date_range(inicio.ceil("8h"), fim - duracao, freq=duracao)
    separacao = inicio + (fim - inicio) * .60
    linhas = []
    n_ativos = n_sem_historico = 0
    momentos = pontos[TIME].to_numpy()
    for t in origens:
        if any(i < t < f for i, f in todas):
            n_ativos += 1
            continue
        esquerda, direita = momentos.searchsorted([(t - duracao).to_datetime64(), t.to_datetime64()])
        amostra = pontos.iloc[max(esquerda, direita - N_JANELA):direita]
        if len(amostra) < MIN_SOLDAS:
            n_sem_historico += 1
            continue
        antecipacao = [float((i - t) / pd.Timedelta(hours=1)) for i, _ in episodios if t <= i < t + duracao]
        linhas.append({"t": t, "evento": bool(antecipacao), "horas": min(antecipacao, default=np.nan),
                       "media": float(amostra["media"].median()), "curvas": float(amostra["curvas"].median())})
    dados = pd.DataFrame(linhas, columns=["t", "evento", "horas", "media", "curvas"])
    treino = dados.loc[dados["t"].lt(separacao)]
    teste = dados.loc[dados["t"].ge(separacao)]
    sinais = {modelo: avaliar(treino, teste, modelo) for modelo in ("media", "curvas")}
    return {
        **identificacao, "estado": "avaliado" if sinais["curvas"] else "insuficiente",
        "inicio": inicio.date().isoformat(), "fim": fim.date().isoformat(),
        "inicio_teste": teste.iloc[0]["t"].isoformat() if not teste.empty else None,
        "janelas": len(origens), "janelas_em_parada": n_ativos, "janelas_sem_historico": n_sem_historico,
        "calibracao": len(treino), "teste": len(teste),
        "frequencia_base": frequencia(int(teste["evento"].sum()), len(teste)),
        "modelos": sinais,
    }
