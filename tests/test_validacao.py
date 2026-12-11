from datetime import datetime, timedelta

import openpyxl
import pandas as pd
import pytest

from app import config, executivo, validacao
from app.weld_store import SENSORS


def test_lista_de_paradas_aplica_a_faixa_da_soldadora(tmp_path):
    caminho = tmp_path / "paradas.xlsx"
    livro = openpyxl.Workbook()
    aba = livro.active
    aba.append([
        "Dt. Início (PE)", "Dt. Fim (PE)", "Equipamento (PE)", "Componente (PE)",
        "Desc. Motivo Parada (PE)", "Desc. Un. Resp. (PE)", "Parada Esperada (PE)",
    ])
    inicio = datetime(2026, 1, 1)
    for codigo in range(74, 86):
        hora = inicio + timedelta(hours=codigo - 74)
        aba.append([
            hora, hora + timedelta(minutes=10), "LZG1", f"{codigo:03d} - Componente",
            "MC-MANUTENÇÃO CORRETIVA", "ME-MANUTENÇÃO ELÉTRICA", "NAO",
        ])
    hora = inicio + timedelta(days=1)
    aba.append([
        hora, hora + timedelta(minutes=10), "LZG1", "080 - Componente",
        "MT-MATÉRIA PRIMA", "PA-PROCESSO ANTERIOR", "NAO",
    ])
    livro.save(caminho)
    livro.close()

    linha, corretivas = validacao.ler_paradas(caminho)
    assert len(linha) == 13
    assert [hora for hora, _ in corretivas] == [
        inicio + timedelta(hours=codigo - 74) for codigo in range(75, 85)
    ]
    painel = executivo.manutencao(caminho)
    assert [item["codigo"] for item in painel["componentes"]] == [
        f"{codigo:03d}" for codigo in range(75, 85)
    ]
    assert all(item["episodios"] == 1 for item in painel["componentes"])
    assert len(painel["historico"]["episodios"]) == 11
    assert painel["historico"]["episodios"][-1]["motivos"] == ["MT-MATÉRIA PRIMA"]
    assert not painel["historico"]["episodios"][-1]["corretiva_eletrica"]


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
