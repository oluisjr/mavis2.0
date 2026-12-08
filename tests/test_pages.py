import json

from app import executivo
from scripts.exportar_pages import exportar
from tests.test_api import base


def test_exportacao_preserva_rotas_relativas_e_opcoes_disponiveis(base, tmp_path, monkeypatch):
    calls = []
    def maintenance(path):
        calls.append(path)
        return {'estado': 'sem_registros', 'componentes': []}
    monkeypatch.setattr(executivo, 'manutencao', maintenance)
    output = tmp_path / 'site'
    paradas = tmp_path / 'paradas-simuladas.xlsx'
    exportar(base, output, quantidade_receitas=1, soldas_por_receita=2, paradas=paradas, demonstracao=True)
    assert calls == [paradas]
    html = (output / 'index.html').read_text()
    assert 'window.MAVIS_STATIC = true' in html
    assert 'href="./static/liquid.css"' in html
    assert 'src="./assets/plotly.js"' in html
    assert 'href="/static/' not in html
    assert (output / '.nojekyll').exists()
    catalog = json.loads((output / 'data/catalogo.json').read_text())
    assert catalog['demonstracao'] is True
    assert len(catalog['receitas']) == 1
    recipe = catalog['receitas'][0]
    assert recipe['id'] == 123
    assert len(recipe['amostras']) == 2
    for weld in recipe['amostras']:
        panel = json.loads((output / f'data/painel-{weld["id"]}.json').read_text())
        assert [w['id'] for w in panel['opcoes']] == [w['id'] for w in recipe['amostras']]
        for sensor in catalog['sensores']:
            assert (output / f'data/mapa-{weld["id"]}-{sensor["id"]}.json').exists()
            item = panel['indicadores'][sensor['id']]
            assert len(item['medias_comparaveis']) == len(item['soldas_comparaveis'])
