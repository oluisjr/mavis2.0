import pandas as pd
import pytest

from app import executivo
from tests.test_api import base, client


def test_comparacao_de_medias_preserva_a_definicao():
    serie = pd.Series([1., 1., 1., 9.] * 4 + [2., 2., 2., 10.])
    r = executivo.comparar_medias(serie, 'CORRENTE')
    assert r['inicial'] == 3
    assert r['final'] == 4
    assert r['percentual'] == pytest.approx(100 / 3)
    assert len(r['ic95']) == 2
    assert executivo.comparar_medias(pd.Series([1.] * 3), 'CORRENTE') is None
    assert executivo.comparar_medias(pd.Series([0.] * 20), 'CORRENTE')['percentual'] is None


def test_previsao_exclui_futuro_e_recusa_origem_na_calibracao(monkeypatch):
    class Store:
        validacao = {'fim': '2025-01-02', 'inicio_teste': '2025-01-02', 'modelos': {
            'curvas': {'limiar': 2.,
                       'calibracao_com_aviso': {'casos': 1, 'total': 20, 'ic95': [0, .3]},
                       'calibracao_sem_aviso': {'casos': 0, 'total': 100, 'ic95': [0, .05]},
                       'com_aviso': {'casos': 0, 'total': 10},
                       'sem_aviso': {'casos': 1, 'total': 100}}}}
        resumos = pd.DataFrame({'DATAHORA': pd.to_datetime([
            '2025-01-03 10:00', '2025-01-03 11:00', '2025-01-03 12:00', '2025-01-03 13:00'])})
        resumos['WELDNº'] = [1, 2, 3, 4]
        resumos = resumos.set_index('WELDNº', drop=False)
    def pontuar(dados):
        assert dados['DATAHORA'].max() == pd.Timestamp('2025-01-03 12:00')
        assert dados.index.name is None
        return dados.assign(curvas=3)
    monkeypatch.setattr(executivo.validacao, 'pontuar', pontuar)
    r = executivo.prever(Store(), pd.Timestamp('2025-01-03 12:00'))
    assert r['aviso'] is True
    assert r['probabilidade'] == pytest.approx(1.5 / 21)
    assert r['soldas'] == 3
    assert r['fim'] == '2025-01-03T20:00:00'
    assert executivo.prever(Store(), pd.Timestamp('2025-01-01'))['estado'] == 'sem_modelo'


def test_api_executivo_respeita_autenticacao_e_solda(client):
    assert client.get('/api/painel/executivo').status_code == 401
    client.post('/api/sessao', json={'senha': 'senha-para-teste'})
    r = client.get('/api/painel/executivo?receita=123&solda=13')
    assert r.status_code == 200
    assert r.json()['selecionada']['id'] == 13
    assert r.json()['indicadores']['CORRENTE']['media'] == pytest.approx(9.55)
    assert client.get('/api/painel/executivo?receita=124&solda=13').status_code == 404
    assert client.get('/').status_code == 200
