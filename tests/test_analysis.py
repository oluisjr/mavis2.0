"""Testes determinísticos. Não dependem de amostras industriais confidenciais."""
import numpy as np
import pandas as pd
from app import analysis


def _amostra(valores, datas=None):
    if datas is None:
        datas = pd.date_range("2026-01-01", periods=len(valores), freq="D")
    return pd.DataFrame({"DATA": datas, "VELOCIDADE": valores})


def test_tendencia_ordenada_cronologicamente():
    df = _amostra([10, 10, 10, 10, 15, 15, 15, 15])
    invertido = df.iloc[::-1].reset_index(drop=True)
    assert analysis.analisar_tendencia(invertido, "VELOCIDADE") == analysis.analisar_tendencia(df, "VELOCIDADE")
    assert "alta" in analysis.analisar_tendencia(df, "VELOCIDADE")


def test_tendencia_insuficiente():
    assert "insuficientes" in analysis.analisar_tendencia(_amostra([1, 2, 3]), "VELOCIDADE")


def test_valores_invalidos_nao_produzem_probabilidade():
    df = _amostra([1, np.nan, np.inf, 1, np.nan, 1])
    assert analysis.calcular_indice_desvio(df, "VELOCIDADE") is None
    assert "insuficientes" in analysis.detectar_anomalia(df, "VELOCIDADE")


def test_referencia_constante_sem_desvio():
    assert analysis.calcular_indice_desvio(_amostra([100] * 12), "VELOCIDADE") == 0.0


def test_mudanca_relevante_aumenta_indice():
    base = [100] * 10
    pequenos = _amostra(base + [100.1] * 4)
    grandes = _amostra(base + [115] * 4)
    assert analysis.calcular_indice_desvio(grandes, "VELOCIDADE") > analysis.calcular_indice_desvio(pequenos, "VELOCIDADE")


def test_heuristica_nao_atribui_falha_com_4_amostras():
    assert analysis.simular_risco_por_regras(_amostra([100, 100, 100, 115]), "VELOCIDADE") is None
    assert analysis.calcular_health_score(None) is None


def test_hipoteses_nao_vazias():
    assert analysis.analisar_causa_raiz("SENSOR_INEXISTENTE")["acoes_recomendadas"]
