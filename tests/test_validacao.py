import pandas as pd
import pytest

from app import config, validacao
from app.weld_store import SENSORS


def test_intervalo_de_wilson_preserva_incerteza_quando_nao_ocorre_evento():
    medida = validacao.frequencia(0, 15)
    assert medida["valor"] == 0
    assert medida["ic95"] == pytest.approx([0, .2038833])
    assert validacao.frequencia(0, 0)["valor"] is None


def test_referencia_nao_usa_soldas_do_mesmo_horario():
    horas = list(pd.date_range("2025-01-01", periods=15, freq="min"))
    horas[-1] = horas[-2]
    ids = list(range(1, len(horas) + 1))
    meta = {"WELDNº": ids, "DATAHORA": horas, "PROGRAM_Nº": 1, "PONTOS": 20,
            "code ENTRY": 1, "code EXIT": 1, "MeasP": 20}
    sinais = {}
    for sensor in (s for s in SENSORS if s not in config.SENSORES_INDISPONIVEIS):
        sinais[sensor] = [20] * 13 + [100, 300]
        for metrica in validacao.METRICAS_CURVA:
            sinais[f"{sensor}__{metrica}"] = [3] * 13 + [9, 12]
    resultado = validacao.pontuar(pd.DataFrame({**meta, **sinais}))
    assert resultado.tail(2)["media"].tolist() == [160, 560]
    assert resultado.tail(2)["curvas"].tolist() == [12, 18]


def test_limiar_do_teste_e_aprendido_so_no_trecho_anterior():
    treino = pd.DataFrame({"curvas": list(range(25)), "evento": [False] * 24 + [True]})
    teste = pd.DataFrame({"curvas": [30, 35, 2], "evento": [True, False, True], "horas": [4., 0., 2.]})
    saida = validacao.avaliar(treino, teste, "curvas")
    assert saida["limiar"] == pytest.approx(20.7)
    assert saida["com_aviso"]["casos"] == 1
    assert saida["antecipadas"]["total"] == 2
    assert saida["antecedencia_horas"] == 4
