"""Exporta cenários para uma publicação estática de avaliação no GitHub Pages."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil

from plotly.offline import get_plotlyjs

from app import config, executivo, indicadores, monitor_tendencias, validacao
from app.weld_store import COUNT, PROGRAM, TIME, WELD, abrir_historico


def exportar(base: Path, destino: Path, quantidade_receitas: int = 12, soldas_por_receita: int = 4,
             paradas: Path | None = None, demonstracao: bool = False):
    store = abrir_historico(base)
    curvas = store.resumos.loc[store.resumos[COUNT].gt(0)]
    maiores = curvas.groupby(PROGRAM).size().nlargest(quantidade_receitas).index.tolist()
    sensores = tuple(s for s in config.NOMES_SENSORES if s not in config.SENSORES_INDISPONIVEIS)
    unidades = {'CORRENTE': 'kA', 'VELOCIDADE': 'm/min', 'PRESSAO_SOLDA': 'kN',
                'PRESSAO_MARTELADOR': 'kN', 'TEMPERATURA': '°C'}
    destino.mkdir(parents=True, exist_ok=True)
    dados_dir = destino / 'data'
    dados_dir.mkdir(exist_ok=True)
    web_dir = destino / 'static'
    web_dir.mkdir(exist_ok=True)
    for nome in ('dashboard.js', 'liquid.css', 'charts.js', 'comparisons.js', 'recipe-panel.js', 'operator-insights.js', 'ui.js', 'pages-api.js'):
        shutil.copy2(config.BASE_DIR / 'web' / nome, web_dir / nome)
    assets = destino / 'assets'
    assets.mkdir(exist_ok=True)
    shutil.copy2(config.ASSETS_DIR / 'images' / 'logo.png', assets / 'mavis.png')
    (assets / 'plotly.js').write_text(get_plotlyjs(), encoding='utf-8')
    html = (config.BASE_DIR / 'web' / 'dashboard.html').read_text(encoding='utf-8')
    html = html.replace('href="/assets/', 'href="./assets/').replace('src="/assets/', 'src="./assets/')
    html = html.replace('href="/static/', 'href="./static/').replace('src="/static/', 'src="./static/')
    html = html.replace('<script type="module"', '<script>window.MAVIS_STATIC = true;</script>\n    <script type="module"')
    html = html.replace('class="brand" href="/"', 'class="brand" href="./"')
    html = html.replace('<body>', '<body class="pages-mode">')
    (destino / 'index.html').write_text(html, encoding='utf-8')
    (destino / '.nojekyll').write_text('')
    pontuacoes = validacao.pontuar(store.resumos.reset_index(drop=True))

    def escrever(nome, dados):
        (dados_dir / nome).write_text(json.dumps(dados, ensure_ascii=False, allow_nan=False, separators=(',', ':')), encoding='utf-8')

    catalogo = {'inicio': curvas[TIME].min().date().isoformat(), 'fim': curvas[TIME].max().date().isoformat(),
                'soldas': len(curvas), 'demonstracao': demonstracao, 'receitas': [], 'sensores': [
                    {'id': s, 'nome': config.NOMES_SENSORES[s].rsplit(' (', 1)[0],
                     'unidade': unidades[s], 'cor': config.CORES[s]} for s in sensores]}
    for receita in sorted(maiores):
        dados = store.soldas(int(receita))
        ultimas = dados.loc[dados[COUNT].gt(0)].tail(soldas_por_receita)
        if receita == 123 and 151336 in dados.index and 151336 not in ultimas.index:
            import pandas as pd
            ultimas = pd.concat([dados.loc[[151336]], ultimas])
        amostras = [indicadores.registro(r) for _, r in ultimas.iloc[::-1].iterrows()]
        catalogo['receitas'].append({'id': int(receita), 'soldas': len(dados),
            'inicio': dados[TIME].min().date().isoformat(), 'fim': dados[TIME].max().date().isoformat(),
            'entradas': sorted(int(v) for v in dados['code ENTRY'].dropna().unique()),
            'saidas': sorted(int(v) for v in dados['code EXIT'].dropna().unique()),
            'padrao': amostras[0]['id'], 'amostras': amostras})
        for solda in amostras:
            numero = solda['id']
            painel = executivo.painel(store, dados, sensores, numero, pontuacoes)
            painel['opcoes'] = amostras
            escrever(f'painel-{numero}.json', painel)
            for sensor in sensores:
                escrever(f'mapa-{numero}-{sensor}.json', monitor_tendencias.mapa_curvas(store, numero, sensor))
        print(f'Receita {receita}: {len(amostras)} cenários', flush=True)
    escrever('catalogo.json', catalogo)
    escrever('manutencao.json', executivo.manutencao(paradas or config.DATA_DIR / 'Copiar de Lista de paradas LZC.xlsx'))
    print(f'Publicação em {destino}. {sum(len(r["amostras"]) for r in catalogo["receitas"])} cenários.', flush=True)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base', type=Path, default=config.DATA_DIR / 'soldas.parquet')
    p.add_argument('--saida', type=Path, default=config.BASE_DIR / 'docs')
    p.add_argument('--receitas', type=int, default=12)
    p.add_argument('--soldas', type=int, default=4)
    p.add_argument('--paradas', type=Path)
    p.add_argument('--demonstracao', action='store_true')
    args = p.parse_args()
    if args.receitas < 1 or args.soldas < 1:
        p.error('Informe ao menos uma receita e uma solda por receita.')
    exportar(args.base, args.saida, args.receitas, args.soldas, args.paradas, args.demonstracao)
