"""Leituras descritivas e cenário experimental com referência temporal explícita."""
from functools import lru_cache
from datetime import datetime
from math import ceil
from pathlib import Path

import numpy as np
import openpyxl
import pandas as pd

from . import config, indicadores, monitor_tendencias, validacao
from .weld_store import COUNT, TIME, WELD, Historico, versao


def comparar_medias(serie: pd.Series, sensor: str) -> dict | None:
    valores = serie.replace([np.inf, -np.inf], np.nan).dropna().to_numpy(dtype=float)
    if len(valores) < 13:
        return None
    n = max(4, ceil(len(valores) * .20))
    inicio, fim = valores[:n], valores[-n:]
    a, b = float(inicio.mean()), float(fim.mean())
    rng = np.random.default_rng(628)

    def reamostrar(v):
        bloco = max(2, round(len(v) ** (1 / 3)))
        pos = rng.integers(len(v), size=(500, ceil(len(v) / bloco)))
        idx = (pos[:, :, None] + np.arange(bloco)) % len(v)
        return v[idx.reshape(500, -1)[:, :len(v)]].mean(axis=1)

    intervalo = np.quantile(reamostrar(fim) - reamostrar(inicio), [.025, .975]).tolist()
    return {"inicial": a, "final": b, "delta": b - a, "ic95": intervalo,
            "percentual": (b - a) / abs(a) * 100 if abs(a) >= 1 / config.FATORES_ESCALA[sensor] else None,
            "por_grupo": n, "soldas": len(valores)}


def prever(store: Historico, origem: pd.Timestamp, pontuacoes: pd.DataFrame | None = None) -> dict:
    relatorio = store.validacao or {}
    modelo = relatorio.get("modelos", {}).get("curvas")
    base = {"origem": origem.isoformat(), "fim": (origem + pd.Timedelta(hours=8)).isoformat(),
            "horizonte_horas": 8, "cobertura_paradas": relatorio.get("fim")}
    if not modelo or "calibracao_com_aviso" not in modelo:
        return {**base, "estado": "sem_modelo", "mensagem": "Reimporte a base com o histórico de paradas para calibrar o cenário."}
    if origem < pd.Timestamp(relatorio["inicio_teste"]):
        return {**base, "estado": "sem_modelo", "mensagem": "A solda pertence ao período de calibração. Selecione uma solda posterior ao início do teste."}
    # A pontuação e a janela excluem toda observação posterior à origem selecionada.
    dados = store.resumos.loc[store.resumos[TIME].le(origem)]
    pontos = (validacao.pontuar(dados.reset_index(drop=True)) if pontuacoes is None
              else pontuacoes.loc[pontuacoes[TIME].le(origem)])
    recentes = pontos.loc[pontos[TIME].gt(origem - pd.Timedelta(hours=8))].tail(8)
    if len(recentes) < validacao.MIN_SOLDAS:
        return {**base, "estado": "insuficiente", "mensagem": "São necessárias três soldas elegíveis nas oito horas anteriores à origem."}
    escore = float(recentes["curvas"].median())
    aviso = escore > modelo["limiar"]
    amostra = modelo["calibracao_com_aviso" if aviso else "calibracao_sem_aviso"]
    if not amostra["total"]:
        return {**base, "estado": "insuficiente", "mensagem": "O estado de aviso selecionado não tem janelas de calibração para estimar uma frequência."}
    return {**base, "estado": "experimental", "escore": escore, "limiar": modelo["limiar"],
            "aviso": aviso, "soldas": len(recentes), "amostra": amostra,
            "probabilidade": (amostra["casos"] + .5) / (amostra["total"] + 1),
            "teste": modelo["com_aviso" if aviso else "sem_aviso"],
            "fora_cobertura": origem > pd.Timestamp(relatorio["fim"]) + pd.Timedelta(days=1)}


def painel(store: Historico, dados: pd.DataFrame, sensores: tuple[str, ...], numero: int | None,
           pontuacoes: pd.DataFrame | None = None) -> dict:
    resultado = monitor_tendencias.montar(store, dados, sensores, numero)
    selecionada = resultado["selecionada"]
    if not selecionada:
        return {**resultado, "previsao": None, "validacao": store.validacao}
    alvo = store.resumos.loc[selecionada["id"]]
    anteriores = monitor_tendencias.comparaveis(store.soldas(selecionada["receita"]), alvo).tail(30)
    sequencia = pd.concat([anteriores, store.resumos.loc[[alvo[WELD]]]])
    resultado["periodo"] = {"inicio": dados[TIME].min().isoformat(), "fim": dados[TIME].max().isoformat()}
    for sensor in sensores:
        item = resultado["indicadores"][sensor]
        medias = sequencia[sensor] / config.FATORES_ESCALA[sensor]
        curva = pd.Series([v["valor"] for v in item["graficos"]["solda"]], dtype=float).dropna()
        item["media"] = indicadores.numero(alvo[sensor] / config.FATORES_ESCALA[sensor])
        item["medias_comparaveis"] = [indicadores.numero(v) for v in medias]
        item["soldas_comparaveis"] = [int(v) for v in sequencia[WELD]]
        item["tendencia_media"] = comparar_medias(medias, sensor)
        item["estatisticas"] = {"mediana": indicadores.numero(curva.median()),
                                "desvio_padrao": indicadores.numero(curva.std()),
                                "p05": indicadores.numero(curva.quantile(.05)),
                                "p95": indicadores.numero(curva.quantile(.95))}
    resultado["previsao"] = prever(store, alvo[TIME], pontuacoes)
    resultado["validacao"] = store.validacao
    return resultado


@lru_cache(maxsize=2)
def _manutencao(caminho: Path, identificador: tuple) -> dict:
    livro = openpyxl.load_workbook(caminho, read_only=True, data_only=True)
    try:
        aba = livro.active
        aba.reset_dimensions()
        linhas = iter(aba.values)
        cabecalho = list(next(linhas, ()))
        grupos = {}
        for valores in linhas:
            r = dict(zip(cabecalho, valores))
            inicio, fim = r.get("Dt. Início (PE)"), r.get("Dt. Fim (PE)")
            componente = str(r.get("Componente (PE)", "")).strip()
            codigo = componente[:3]
            if (str(r.get("Equipamento (PE)", "")).strip().upper() != validacao.LINHA or
                    codigo not in validacao.COMPONENTES_SOLDADORA or
                    "CORRETIVA" not in str(r.get("Desc. Motivo Parada (PE)", "")).upper() or
                    not str(r.get("Desc. Un. Resp. (PE)", "")).strip().upper().startswith("ME-") or
                    str(r.get("Parada Esperada (PE)", "")).strip().upper() not in {"NAO", "NÃO"} or
                    not isinstance(inicio, datetime) or not isinstance(fim, datetime) or fim <= inicio):
                continue
            nota = str(r.get("Observação (PE)") or "Sem descrição no apontamento").strip()
            grupo = grupos.setdefault(codigo, {"codigo": codigo, "nome": componente[6:].strip(), "registros": []})
            grupo["registros"].append((pd.Timestamp(inicio), pd.Timestamp(fim), nota))
    finally:
        livro.close()
    saida = []
    for grupo in grupos.values():
        episodios = []
        for inicio, fim, nota in sorted(grupo.pop("registros")):
            if episodios and inicio <= episodios[-1]["fim"] + pd.Timedelta(seconds=1):
                episodios[-1]["fim"] = max(episodios[-1]["fim"], fim)
                if nota not in episodios[-1]["notas"]:
                    episodios[-1]["notas"].append(nota)
            else:
                episodios.append({"inicio": inicio, "fim": fim, "notas": [nota]})
        grupo["episodios"] = len(episodios)
        grupo["minutos"] = sum((e["fim"] - e["inicio"]).total_seconds() / 60 for e in episodios)
        grupo["ultimos"] = [{"inicio": e["inicio"].isoformat(), "fim": e["fim"].isoformat(),
                              "notas": e["notas"]} for e in episodios[-2:][::-1]]
        saida.append(grupo)
    from .stop_history import historico_paradas

    return {"estado": "disponivel", "linha": validacao.LINHA,
            "componentes": sorted(saida, key=lambda g: (-g["episodios"], g["codigo"])),
            "historico": historico_paradas([caminho])}


def manutencao(caminho: Path) -> dict:
    try:
        return _manutencao(caminho, versao(caminho))
    except FileNotFoundError:
        return {"estado": "sem_registros", "componentes": []}
