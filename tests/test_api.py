"""Regressões de conversão, série temporal e perfil individual pela API."""
from datetime import datetime, timedelta

import pytest
import pandas as pd
from fastapi.testclient import TestClient

from app import config, indicadores, monitor_tendencias
from app.server import create_app
from app.weld_store import Historico, abrir_historico
from scripts.importar_soldas import importar


def gravar_txt(pasta, id_, horario, valores, receita=123, entrada=2):
    caminho = pasta / f"WeldNo_{id_}.txt"
    cabecalho = (
        f"Program No = {receita}\nWeld No = {id_}\nMeasP = {len(valores)}\n"
        f"Create Time = {horario:%H:%M}\nCreate Date = {horario:%Y/%m/%d}\n\n"
        f"Mat. code Entry = {entrada}\nMat. code Exit = 3\n"
        "Mat. thickn. Entry = 1.25\nMat. thickn. Exit = 1.3\n"
        "Mat. width Entry = 1090\nMat. width Exit = 1100\n\n"
    )
    pontos = [f"{i},600,{v},180,63806,510" for i, v in enumerate(valores, start=1)]
    caminho.write_text(cabecalho + "\n".join(pontos), encoding="utf-8")
    return caminho


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    pasta = tmp_path_factory.mktemp("historico")
    t0 = datetime(2026, 1, 1)
    for i in range(1, 13):
        gravar_txt(pasta, i, t0 + timedelta(minutes=i), [100] * 16)
    gravar_txt(pasta, 13, t0 + timedelta(minutes=13), [100] * 3 + [64, 64] + [100] * 11)
    gravar_txt(pasta, 14, t0 + timedelta(days=2), [160] * 16)
    gravar_txt(pasta, 15, t0 + timedelta(days=1, minutes=10), [400] * 16, receita=124, entrada=4)
    destino = pasta / "soldas.parquet"
    assert importar(pasta, pasta, None, destino) == {"soldas": 15, "com_curva": 15, "pontos": 240}
    return destino


@pytest.fixture
def client(base):
    with TestClient(create_app(base, senhas=("senha-para-teste",)), base_url="http://127.0.0.1") as cli:
        yield cli


def login(cli):
    response = cli.post("/api/sessao", json={"senha": "senha-para-teste"})
    assert response.status_code == 200
    return response


def test_consulta_requer_sessao_quando_ha_senha(client):
    assert client.get("/soldas/13").status_code == 200
    for origem in ("/api/catalogo", "/api/soldas", "/api/soldas/13", "/api/tendencia",
                   "/api/painel", "/api/painel/tendencias", "/api/soldas/13/painel"):
        assert client.get(origem).status_code == 401
    assert client.post("/api/sessao", json={"senha": "incorreta"}).status_code == 401
    assert "HttpOnly" in login(client).headers["set-cookie"]
    assert client.get("/api/catalogo").json()["soldas"] == 15
    assert client.delete("/api/sessao").status_code == 200
    assert client.get("/api/soldas/13").status_code == 401


def test_filtros_periodo_e_paginacao(client):
    login(client)
    query = "receita=123&entrada=2&saida=3&fim=2026-01-01"
    lista = client.get(f"/api/soldas?{query}&pagina=2&tamanho=3").json()
    assert lista["total"] == 13
    assert [item["id"] for item in lista["soldas"]] == [10, 9, 8]
    diario = client.get("/api/tendencia?receita=123&periodo=dia").json()
    assert diario["serie"][0]["mediana"] == 10
    assert diario["serie"][1]["validas"] == 0
    assert diario["serie"][1]["mediana"] is None
    assert diario["serie"][2]["mediana"] == 16
    mensal = client.get("/api/tendencia?receita=123&periodo=mes&metrica=oscilacao").json()
    assert len(mensal["serie"]) == 1
    assert mensal["serie"][0]["validas"] == 14
    assert mensal["serie"][0]["p95"] > 0
    assert client.get("/api/tendencia?entrada=9").json()["serie"] == []
    assert client.get("/api/tendencia?inicio=2026-01-03&fim=2026-01-01").status_code == 422


def test_perfil_conserva_os_pontos_e_usa_apenas_referencias_anteriores(client):
    login(client)
    detalhe = client.get("/api/soldas/13").json()
    assert detalhe["solda"]["pontos"] == 16
    assert [p["ponto"] for p in detalhe["curva"]] == list(range(1, 17))
    assert detalhe["referencias"] == 12
    assert all(p["mediana"] == 10 for p in detalhe["curva"])
    assert detalhe["estatisticas"]["minimo"] == 6.4
    assert detalhe["estatisticas"]["fora"] == 2
    assert detalhe["ciclo"]["forma"] == "estavel"
    assert len(detalhe["ciclo"]["trechos"]) == 3
    serie = detalhe["sequencia"]["serie"]
    assert [w["id"] for w in serie] == list(range(1, 14))
    assert [w["id"] for w in serie if w["selecionada"]] == [13]
    assert detalhe["sequencia"]["patamar"]["direcao"] == "estavel"
    assert detalhe["global"]["nivel"]["soldas"] == 14
    assert detalhe["trechos"] == [
        {"inicio": 4, "fim": 5, "pontos": 2, "direcao": "Abaixo", "afastamento": pytest.approx(3.6)},
    ]
    recente = client.get("/api/soldas/1").json()
    assert recente["referencias"] == 0
    assert recente["curva"][0]["p95"] is None
    assert recente["sequencia"]["patamar"] is None
    assert client.get("/api/soldas/999").status_code == 404


def test_tendencia_no_ciclo_respeita_ordem_e_preserva_a_recuperacao():
    valores = pd.Series([10.] * 4 + [7.] * 4 + [10.] * 4, index=range(1, 13))
    ciclo = indicadores.tendencia_no_ciclo(valores, "CORRENTE")
    assert ciclo["forma"] == "cai_recupera"
    assert ciclo["trechos"] == [
        {"inicio": 1, "fim": 4, "mediana": 10.},
        {"inicio": 5, "fim": 8, "mediana": 7.},
        {"inicio": 9, "fim": 12, "mediana": 10.},
    ]


def test_tendencia_global_indica_queda_com_os_extremos_da_serie():
    dados = pd.DataFrame({
        "PROGRAM_Nº": [123] * 5, "PONTOS": [16] * 5,
        "DATAHORA": pd.date_range("2026-01-01", periods=5, freq="MS"),
        "CORRENTE": [100, 100, 170, 80, 80],
    })
    analise = indicadores.tendencia(dados, "CORRENTE", "mes", "nivel")
    assert analise["mudanca"]["direcao"] == "queda"
    assert analise["mudanca"]["inicial"] == 10
    assert analise["mudanca"]["final"] == 8
    assert analise["mudanca"]["percentual"] == -20
    assert analise["serie"][2]["mediana"] == 17


def test_monitor_reune_tendencias_e_curvas_com_uma_leitura_dos_pontos(client, monkeypatch):
    login(client)
    resposta = client.get("/api/painel?receita=123&fim=2026-01-01&periodo=dia").json()
    assert resposta["soldas"] == resposta["com_curva"] == 13
    assert [r["id"] for r in resposta["recentes"]] == [13, 12, 11, 10, 9, 8]
    assert resposta["tendencias"]["CORRENTE"]["nivel"]["serie"][0]["mediana"] == 10
    assert resposta["tendencias"]["CORRENTE"]["oscilacao"]["serie"][0]["validas"] == 13

    chamadas = []
    pontos = Historico.pontos

    def contar(self, *args, **kwargs):
        chamadas.append(args[0])
        return pontos(self, *args, **kwargs)

    monkeypatch.setattr(Historico, "pontos", contar)
    painel = client.get("/api/soldas/13/painel").json()
    assert chamadas == [123]
    assert set(painel["sensores"]) == set(resposta["tendencias"])
    assert all(len(r["curva"]) == 16 for r in painel["sensores"].values())
    corrente = painel["sensores"]["CORRENTE"]
    assert corrente["referencias"] == 12
    assert corrente["estatisticas"]["fora"] == 2


def test_inicio_retorna_as_quatro_granularidades_e_taxa_por_solda(client):
    login(client)
    resposta = client.get("/api/painel/tendencias?receita=123")
    assert resposta.status_code == 200
    painel = resposta.json()
    assert painel["soldas"] == painel["comparaveis"] == 14
    corrente = painel["indicadores"]["CORRENTE"]
    assert list(corrente["graficos"]) == ["solda", "dia", "mes", "ano"]
    assert painel["selecionada"]["id"] == 14
    assert [p["ponto"] for p in corrente["graficos"]["solda"]] == list(range(1, 17))
    assert [p["valor"] for p in corrente["graficos"]["solda"]] == [16] * 16
    assert corrente["graficos"]["dia"][1]["p90"] is None
    assert corrente["graficos"]["mes"][0]["pico"] == pytest.approx(3.6)
    assert corrente["graficos"]["mes"][0]["solda_pico"] == 13
    assert corrente["triagem"]["estado"] == "perfil"
    assert corrente["triagem"]["trecho"] == 16
    anterior = client.get("/api/painel/tendencias?receita=123&solda=13").json()
    assert anterior["selecionada"]["id"] == 13
    perfil = anterior["indicadores"]["CORRENTE"]
    assert [p["valor"] for p in perfil["graficos"]["solda"][3:5]] == [6.4, 6.4]
    assert perfil["triagem"]["estado"] == "pico"
    primeira = client.get("/api/painel/tendencias?receita=123&solda=1").json()
    assert primeira["indicadores"]["CORRENTE"]["triagem"]["estado"] == "insuficiente"
    assert client.get("/api/painel/tendencias?receita=124&solda=13").status_code == 404


@pytest.mark.parametrize(("ultimas", "pico", "estado"), [
    ([2.] * 4, 3., "normal"), ([3.] * 4, 3., "elevada"),
    ([2.] * 4, 9., "pico"), ([1., 2., 4., 5.], 3., "atencao"),
])
def test_triagem_distingue_tendencia_robusta_de_pico_e_incerteza(ultimas, pico, estado):
    serie = pd.Series([2.] * 16 + ultimas)
    global_ = monitor_tendencias.analisar_tendencia(serie, "CORRENTE")
    recente = monitor_tendencias.analisar_tendencia(serie, "CORRENTE", por_solda=True)
    resultado = monitor_tendencias.triagem(global_, recente, pd.Series([3.] * 19 + [pico]), "CORRENTE")
    assert resultado["estado"] == estado
    assert recente["por_solda"] == pytest.approx((pd.Series(ultimas).median() - 2) * 50 / 16)


def test_perfil_deslocado_mantem_aviso_com_oscilacao_constante():
    serie = pd.Series([2.] * 20)
    global_ = monitor_tendencias.analisar_tendencia(serie, "CORRENTE")
    recente = monitor_tendencias.analisar_tendencia(serie, "CORRENTE", por_solda=True)
    dados = {"validos": 100, "comparaveis": 100, "maior_trecho": 72}
    saida = monitor_tendencias.triagem(global_, recente, pd.Series([3.] * 20), "CORRENTE", dados)
    assert saida["estado"] == "perfil"
    assert saida["trecho"] == 72


def test_cascata_usa_pontos_originais_e_exclui_soldas_posteriores(client):
    login(client)
    resposta = client.get("/api/soldas/13/mapa").json()
    assert [c["id"] for c in resposta["curvas"]] == list(range(1, 14))
    assert resposta["curvas"][-1]["pontos"] == list(range(1, 17))
    assert resposta["curvas"][-1]["valores"][3:5] == [6.4, 6.4]
    assert resposta["curvas"][-1]["oscilacoes"][3:5] == pytest.approx([3.6, 3.6])
    assert resposta["curvas"][-2]["oscilacoes"] == [0] * 16
    assert resposta["relevo"] is None
    assert client.get("/api/validacao").json()["estado"] == "sem_registros"


def test_relevo_compara_os_pontos_com_uma_janela_anterior_a_malha(client):
    login(client)
    resposta = client.get("/api/soldas/14/mapa").json()
    relevo = resposta["relevo"]
    assert relevo["referencias"] == 12
    assert relevo["pontos"] == list(range(1, 17))
    assert [curva["id"] for curva in relevo["curvas"]] == [13, 14]
    assert relevo["curvas"][0]["desvios"][3:5] == pytest.approx([-3.6, -3.6])
    assert relevo["curvas"][1]["desvios"] == [6] * 16
    assert len(resposta["curvas"]) == 14


def test_importacao_incompleta_preserva_base_anterior(tmp_path):
    fonte = gravar_txt(tmp_path, 13, datetime(2026, 1, 1), [100] * 16)
    destino = tmp_path / "soldas.parquet"
    importar(tmp_path, tmp_path, None, destino)
    publicado = destino.read_bytes()
    original = fonte.read_text(encoding="utf-8")
    fonte.write_text(original.replace("MeasP = 16", "MeasP = 15"), encoding="utf-8")
    with pytest.raises(ValueError, match="quantidade de pontos"):
        importar(tmp_path, tmp_path, None, destino)
    assert destino.read_bytes() == publicado
    fonte.write_text(original, encoding="utf-8")
    anterior = abrir_historico(destino).versao
    gravar_txt(tmp_path, 14, datetime(2026, 1, 2), [110] * 16)
    importar(tmp_path, tmp_path, None, destino)
    atualizado = abrir_historico(destino)
    assert atualizado.versao != anterior
    assert list(atualizado.resumos.index) == [13, 14]


@pytest.mark.integration
def test_registro_resumido_e_curva_do_txt():
    caminho = config.DATA_DIR / "soldas.parquet"
    if not caminho.exists():
        pytest.skip("Histórico consolidado não presente.")
    store = abrir_historico(caminho)
    if 154938 not in store.resumos.index:
        pytest.skip("Lote de validação não presente.")
    with TestClient(create_app(caminho, senhas=("senha-para-teste",)), base_url="http://127.0.0.1") as cli:
        login(cli)
        detalhe = cli.get("/api/soldas/154938").json()
        assert detalhe["solda"]["origem"] == "TXT"
        assert len(detalhe["curva"]) == 209
        assert [p["valor"] for p in detalhe["curva"][100:103]] == [6.4, 6.4, 6.4]
        txt = config.BASE_DIR / "dados" / "WeldNo_154938.txt"
        if txt.exists():
            leituras = [list(map(int, linha.split(","))) for linha in txt.read_text().splitlines() if "," in linha]
            inicio = cli.get("/api/painel/tendencias?receita=124&solda=154938").json()
            pontos = inicio["indicadores"]["CORRENTE"]["graficos"]["solda"]
            assert [(p["ponto"], p["valor"]) for p in pontos] == [(l[0], l[2] / 10) for l in leituras]
        resumos = store.resumos.loc[store.resumos["PONTOS"].eq(0)]
        if not resumos.empty:
            resultado = cli.get(f"/api/soldas/{resumos.index[0]}").json()
            assert resultado["solda"]["origem"] == "Excel"
            assert resultado["curva"] == []
