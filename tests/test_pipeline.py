from datetime import datetime
import json
from zipfile import ZipFile

import numpy as np
import pandas as pd
import pytest

from app.recipe_analytics import analyze, sensor_statistics
from app.weld_store import PROGRAM, WELD, TIME, COUNT, CONTEXT, OPTIONAL
from scripts.pipeline_weldno import run, extract_zip
from scripts.publicar_supabase import publish
from scripts.preparar_supabase import preparar
from scripts.sincronizar_supabase import validate
from tests.test_api import gravar_txt, base


def summaries(values):
    n = len(values)
    return pd.DataFrame({PROGRAM: [123] * n, WELD: range(n), TIME: pd.date_range('2025-01-01', periods=n, freq='h'),
                         COUNT: [4] * n, **{c: [1] * n for c in (*CONTEXT, *OPTIONAL)}, 'CORRENTE': values})


def test_frozen_baseline_detects_shift_without_retraining_on_future():
    data = summaries([100.] * 70 + [120.] * 30)
    stats = sensor_statistics(data, 'CORRENTE')
    assert stats['referencia_n'] == 70
    assert stats['media_referencia'] == 10
    assert stats['media_recente'] == 12
    assert stats['percentual'] == 20
    assert stats['ic95_delta'] == [2, 2]
    assert stats['fora'] == 30
    assert stats['ewma_alerta'] and stats['cusum_alerta']
    assert stats['mudanca_sustentada']
    assert '30 soldas' in stats['texto']
    constant = sensor_statistics(summaries([100.] * 100), 'CORRENTE')
    assert constant['estado'] == 'estavel'
    assert constant['fora'] == 0
    assert not constant['ewma_alerta'] and not constant['cusum_alerta']


def test_material_and_dimensions_are_not_mixed_and_invalid_values_not_probabilities():
    data = summaries([100.] * 40 + [200.] * 40)
    data.loc[40:, 'THICKN_ENTRY'] = 2
    report = analyze(data, ['CORRENTE'])
    assert len(report['receitas'][0]['contextos']) == 2
    assert sorted(c['sensores']['CORRENTE']['media'] for c in report['receitas'][0]['contextos']) == [10, 20]
    empty = sensor_statistics(summaries([np.nan, np.inf]), 'CORRENTE')
    assert empty['n'] == 0 and 'frequencia_fora' not in empty


def test_recipe_pattern_remains_anchored_when_later_welds_are_added():
    original = analyze(summaries([100.] * 30), ['CORRENTE'])['receitas'][0]
    data = summaries([100.] * 30 + [150.] * 38)
    data.loc[38:, 'WIDTH ENTRY'] = 2
    extended = analyze(data, ['CORRENTE'])['receitas'][0]
    same = next(c for c in extended['contextos'] if c['contexto']['WIDTH ENTRY'] == 1)
    anchor = same['padrao_historico']['CORRENTE']
    assert anchor == original['contextos'][0]['padrao_historico']['CORRENTE']
    assert anchor['mediana'] == anchor['p05'] == anchor['p95'] == 10.
    assert anchor['soldas'] == list(range(30))
    assert extended['faixa_geral']['CORRENTE']['mediana'] == 15.
    data.loc[:9, COUNT] = 0
    with_summaries = analyze(data, ['CORRENTE'])['receitas'][0]
    assert with_summaries['contextos'][-1]['padrao_historico']['CORRENTE'] == {'n': 28, 'estado': 'insuficiente'}


def test_pipeline_deduplicates_and_rejects_conflicts_preserving_previous_base(tmp_path):
    source = tmp_path / 'input'
    source.mkdir()
    file = gravar_txt(source, 1, datetime(2025, 1, 1), [100] * 4)
    sub = source / 'copy'
    sub.mkdir()
    (sub / 'weldno_1.TXT').write_bytes(file.read_bytes())
    output = tmp_path / 'output'
    manifest = run(source, None, output)
    assert manifest['soldas'] == 1
    assert [a['estado'] for a in manifest['arquivos']].count('duplicado') == 1
    assert json.loads((output / 'receitas.json').read_text())['receitas'][0]['medias']['CORRENTE'] == 10
    previous = (output / 'soldas.parquet').read_bytes()
    (sub / 'weldno_1.TXT').write_text(file.read_text().replace(',100,', ',200,'))
    with pytest.raises(ValueError, match='rejeitado'):
        run(source, None, output)
    assert (output / 'soldas.parquet').read_bytes() == previous
    assert json.loads((output / 'proveniencia.json').read_text())['estado'] == 'bloqueado_por_validacao'


def test_zip_rejects_path_traversal_and_publication_contains_no_data(tmp_path):
    archive = tmp_path / 'weldno.zip'
    with ZipFile(archive, 'w') as z:
        z.writestr('../escape.txt', 'bad')
    with pytest.raises(ValueError, match='caminho externo'):
        extract_zip(archive, tmp_path / 'extracted')
    site = tmp_path / 'site'
    (site / 'data').mkdir(parents=True)
    (site / 'data/raw.json').write_text('private')
    publish(site, 'https://example.supabase.co', 'sb_publishable_example')
    assert not (site / 'data').exists()
    html = (site / 'index.html').read_text()
    assert 'supabase-config.js' in html and 'MAVIS_STATIC' not in html
    assert (site / 'static/vendor/supabase.js').exists()
    config_text=(site / 'supabase-config.js').read_text()
    settings=json.loads(config_text.split(' = ',1)[1].rstrip(';\n'))
    assert settings['accessMode'] == 'tokens'
    assert settings['siteUrl'] == 'https://oluisjr.github.io/mavis2.0/docs/'
    assert 'localhost' not in config_text
    assert (site / 'static/access-panel.js').exists()
    assert 'login-email' not in html
    assert 'name="token"' in html
    with pytest.raises(ValueError, match='secretas'):
        publish(site, 'https://example.supabase.co', 'service_role_secret')


def test_incremental_union_is_idempotent_and_conflicts_do_not_replace_base(tmp_path):
    source = tmp_path / 'first'
    source.mkdir()
    first = gravar_txt(source, 1, datetime(2025, 1, 1), [100] * 4)
    output = tmp_path / 'result'
    run(source, None, output)
    additions = tmp_path / 'second'
    additions.mkdir()
    (additions / first.name).write_bytes(first.read_bytes())
    gravar_txt(additions, 2, datetime(2025, 1, 2), [120] * 4)
    manifest = run(additions, None, output, previous=output / 'soldas.parquet')
    assert manifest['soldas'] == 2
    before = (output / 'soldas.parquet').read_bytes()
    again = run(additions, None, output, previous=output / 'soldas.parquet')
    assert again['base_sha256'] == manifest['base_sha256']
    assert (output / 'soldas.parquet').read_bytes() == before
    assert len(list((output / 'auditorias').glob('*.json'))) >= 2
    gravar_txt(additions, 1, datetime(2025, 1, 1), [200] * 4)
    with pytest.raises(ValueError, match='Conflito com a base anterior'):
        run(additions, None, output, previous=output / 'soldas.parquet')
    assert (output / 'soldas.parquet').read_bytes() == before


def test_pms_buffer_is_a_weld_alias_and_is_deduplicated(tmp_path):
    source = tmp_path / 'weldno'
    source.mkdir()
    canonical = gravar_txt(source, 156578, datetime(2026, 4, 29), [100] * 5)
    (source / 'PMS-DATA-BUFF.txt').write_bytes(canonical.read_bytes() + b'\n\n')
    manifest = run(source, None, tmp_path / 'output')
    assert manifest['soldas'] == 1
    assert sorted(item['estado'] for item in manifest['arquivos']) == ['duplicado', 'valido']


def test_supabase_batches_are_checked_and_corruption_blocks_sync(base, tmp_path, monkeypatch):
    from app import executivo
    monkeypatch.setattr(executivo, 'manutencao', lambda p: {'estado': 'sem_registros', 'componentes': []})
    stops = tmp_path / 'stops.xlsx'
    pd.DataFrame(columns=['Equipamento (PE)']).to_excel(stops, index=False)
    destination = tmp_path / 'sql'
    preparar(base, destination, stops)
    manifest, names = validate(destination)
    assert manifest['welds'] == manifest['curves'] == 15
    assert manifest['points'] == manifest['staged_points'] == 240
    assert names == ['stage.sql', *manifest['files'], 'publish.sql', 'metadata.sql']
    first = destination / manifest['files'][0]
    assert first.read_text().startswith('insert into pg_temp.mavis_import_welds')
    assert 'public.mavis_' not in first.read_text()
    release = (destination / 'publish.sql').read_text()
    assert release.count('on conflict (weld_id) do nothing') == 2
    assert 'do update' not in release
    first.write_text(first.read_text() + '-- altered')
    with pytest.raises(ValueError, match='checksum'):
        validate(destination)
