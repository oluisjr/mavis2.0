"""Prepara lotes SQL locais para importar a base operacional em um Supabase autenticado."""
from __future__ import annotations
import argparse
import base64
import hashlib
import json
from pathlib import Path
import zlib

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

from app import config, executivo, validacao
from app.weld_store import COUNT, POINT, PROGRAM, RECORD, SENSORS, TIME, WELD, abrir_historico


def literal(value):
    if value is None or isinstance(value, float) and not np.isfinite(value):
        return 'NULL'
    if isinstance(value, (int, float, np.number)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def serializar(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def preparar(base: Path, destino: Path, paradas: Path, *, novas_apos=None, paradas_anteriores=()):
    destino.mkdir(parents=True, exist_ok=True)
    (destino / 'maintenance.sql').unlink(missing_ok=True)
    historico = abrir_historico(base)
    pontuacoes = validacao.pontuar(historico.resumos.reset_index(drop=True)).set_index(WELD)
    prefixo = 'insert into public.mavis_welds (weld_id,recipe_id,recorded_at,material_in,material_out,measp,points,source,thickness_in,thickness_out,width_in,width_out,means,features,score_curves,score_mean) values '
    sufixo = ' on conflict(weld_id) do update set recipe_id=excluded.recipe_id,recorded_at=excluded.recorded_at,material_in=excluded.material_in,material_out=excluded.material_out,measp=excluded.measp,points=excluded.points,source=excluded.source,thickness_in=excluded.thickness_in,thickness_out=excluded.thickness_out,width_in=excluded.width_in,width_out=excluded.width_out,means=excluded.means,features=excluded.features,score_curves=excluded.score_curves,score_mean=excluded.score_mean;'
    lote, curvas, n, bytes_lote = [], [], 0, 0
    total_pontos = int(historico.resumos[COUNT].sum())
    novos_limites = [(TIME, '>', pd.Timestamp(novas_apos).to_pydatetime())] if novas_apos else []

    def escrever_lote():
        nonlocal lote, curvas, n, bytes_lote
        if not lote:
            return
        n += 1
        sql = ('with imported as (' + prefixo + ','.join(lote) + sufixo.rstrip(';') + ' returning weld_id)'
               ' insert into public.mavis_curves(weld_id,encoding,payload) values ' + ','.join(curvas) +
               ' on conflict(weld_id) do update set encoding=excluded.encoding,payload=excluded.payload;')
        (destino / f'batch-{n:04d}.sql').write_text(sql, encoding='utf-8')
        lote, curvas, bytes_lote = [], [], 0

    for receita in sorted(historico.resumos[PROGRAM].unique()):
        dados = pq.read_table(base, columns=[WELD, POINT, *SENSORS],
                             filters=[(RECORD, '=', 'ponto'), (PROGRAM, '=', int(receita)), *novos_limites]).to_pandas()
        for numero, grupo in dados.groupby(WELD, sort=False):
            grupo = grupo.sort_values(POINT)
            row = historico.resumos.loc[numero]
            score = pontuacoes.loc[numero] if numero in pontuacoes.index else None
            medias = [float(row[s]) / config.FATORES_ESCALA[s] for s in SENSORS]
            features = [[float(row[f'{s}__{m}']) / config.FATORES_ESCALA[s] if pd.notna(row[f'{s}__{m}']) else None
                         for m in ('faixa90','pico99','pico_max')] for s in SENSORS]
            valores = [int(numero), int(receita), row[TIME].isoformat(), int(row['code ENTRY']), int(row['code EXIT']),
                       int(row['MeasP']), int(row[COUNT]), row['ORIGEM'], row['THICKN_ENTRY'], row['THICKN_EXIT'],
                       row['WIDTH ENTRY'], row['WIDTH EXIT'], serializar(medias), serializar(features),
                       None if score is None else float(score['curvas']), None if score is None else float(score['media'])]
            item = '('+','.join(literal(v) for v in valores)+')'
            array = grupo[[POINT, *SENSORS]].to_numpy(dtype='<f8').T.copy()
            payload = base64.b64encode(zlib.compress(array.tobytes(), level=9)).decode()
            item_curva = f"({int(numero)},'mavis-f64-zlib-v1',{literal(payload)})"
            if bytes_lote + len(item) + len(item_curva) > 140_000:
                escrever_lote()
            lote.append(item)
            curvas.append(item_curva)
            bytes_lote += len(item) + len(item_curva)
        print('Receita',int(receita),'preparada',flush=True)
    escrever_lote()
    receitas = []
    for receita, grupo in historico.resumos.groupby(PROGRAM):
        receitas.append({'id':int(receita),'soldas':len(grupo),'inicio':grupo[TIME].min().date().isoformat(),
                         'fim':grupo[TIME].max().date().isoformat(),
                         'entradas':sorted(int(v) for v in grupo['code ENTRY'].dropna().unique()),
                         'saidas':sorted(int(v) for v in grupo['code EXIT'].dropna().unique())})
    units = {'CORRENTE':'kA','VELOCIDADE':'m/min','PRESSAO_SOLDA':'kN','PRESSAO_MARTELADOR':'kN','TEMPERATURA':'°C'}
    catalogo = {'demonstracao':False,'soldas':len(historico.resumos),'inicio':historico.resumos[TIME].min().date().isoformat(),
                'fim':historico.resumos[TIME].max().date().isoformat(),'receitas':receitas,
                'sensor_order':list(SENSORS),'scales':config.FATORES_ESCALA,
                'sensores':[{'id':s,'nome':config.NOMES_SENSORES[s].rsplit(' (',1)[0],'unidade':units[s],'cor':config.CORES[s]}
                            for s in SENSORS if s not in config.SENSORES_INDISPONIVEIS]}
    manutencao = executivo.manutencao(paradas)
    if paradas_anteriores:
        from app.stop_history import historico_paradas
        manutencao['historico'] = historico_paradas([*paradas_anteriores, paradas])
    metadados = {'catalogo':catalogo,'validacao':historico.validacao or {'estado':'sem_registros'},
                 'manutencao':manutencao,
                 'dataset':{'sha256':hashlib.sha256(base.read_bytes()).hexdigest(),'welds':len(historico.resumos),
                            'points':total_pontos,'encoding':'mavis-f64-zlib-v1'}}
    sql = 'insert into public.mavis_meta(key,value) values '+','.join('('+literal(k)+','+literal(serializar(v))+')' for k,v in metadados.items())+' on conflict(key) do update set value=excluded.value;'
    (destino/'metadata.sql').write_text(sql)
    original = pd.read_excel(paradas)
    records=[]
    for _,row in original.iterrows():
        values={str(k):(None if pd.isna(v) else v.isoformat() if hasattr(v,'isoformat') else str(v)) for k,v in row.items()}
        text=serializar(values)
        identifier=hashlib.sha256(text.encode()).hexdigest()
        if values.get('Equipamento (PE)') != 'LZG1' or not values.get('Dt. Início (PE)'):
            continue
        records.append('('+','.join(literal(v) for v in [identifier,values['Dt. Início (PE)'],str(values.get('Componente (PE)') or '')[:3],text])+')')
    if records:
        (destino/'maintenance.sql').write_text('insert into public.mavis_maintenance(record_id,recorded_at,component,payload) values '+','.join(records)+' on conflict(record_id) do update set payload=excluded.payload;')
    manifest={'batches':n,'welds':len(historico.resumos),'points':total_pontos,'files':[f'batch-{i:04d}.sql' for i in range(1,n+1)]}
    manifest['sha256'] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in destino.glob('*.sql') if p.name in {*manifest['files'], 'metadata.sql', 'maintenance.sql'}}
    (destino/'manifest.json').write_text(serializar(manifest))
    print('Preparação finalizada',manifest['batches'],'lotes',manifest['welds'],'soldas',manifest['points'],'pontos',flush=True)


if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base',type=Path,required=True)
    p.add_argument('--saida',type=Path,required=True)
    p.add_argument('--paradas',type=Path,required=True)
    p.add_argument('--paradas-anteriores', type=Path, action='append', default=[],
                   help='Complementa o histórico de paradas. A validação usa a lista principal.')
    p.add_argument('--novas-apos', help='Gera lotes de curvas posteriores ao horário já consolidado no Supabase.')
    args=p.parse_args()
    preparar(args.base,args.saida,args.paradas,
             novas_apos=args.novas_apos,paradas_anteriores=args.paradas_anteriores)
