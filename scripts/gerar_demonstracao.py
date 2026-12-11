"""Gera uma base inteiramente sintética para testar a interface pública do MAVIS."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import openpyxl
import pandas as pd
import pyarrow.parquet as pq

from app import config, validacao
from app.weld_store import POINT, PROGRAM, SCHEMA, SENSORS, SOURCE, TIME, WELD
from scripts.importar_soldas import escrever, resumir

RECEITAS = (1, 3, 6, 8, 10, 123, 124, 125, 126, 127, 240, 580)


def gerar(destino: Path):
    destino.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(2607)
    inicio = pd.Timestamp('2026-01-01')
    p = np.arange(240)
    resumos = []
    with pq.ParquetWriter(destino / 'soldas.parquet', SCHEMA, compression='zstd') as writer:
        for k, receita in enumerate(RECEITAS):
            blocos = []
            for j in range(160):
                horario = inicio + pd.Timedelta(hours=j * 6)
                alerta = 1.0 if j % 16 in (2, 3) else .0
                fase = j / 12
                corrente = (8.6 + .05 * k + .55 * j / 159 + 1.15 * (1 - np.exp(-p / 13))
                            - .5 * np.exp(-(239 - p) / 12) + .12 * np.sin(p / 15 + fase)
                            + rng.normal(0, .028, 240) + alerta * .75 * np.sin(p / 2))
                pressao = 35 + .2 * k + .4 * np.sin(p / 42) + .08 * np.cos(fase) + rng.normal(0, .06, 240)
                velocidade = 1.5 + .02 * k + .06 * np.sin(p / 27 + .1 * fase) + rng.normal(0, .007, 240)
                martelador = 10 + .12 * k + .12 * np.sin(p / 21) - .6 * max(0, (j - 148) / 11) + rng.normal(0, .025, 240)
                sinais = {'CORRENTE': corrente, 'PRESSAO_SOLDA': pressao,
                          'VELOCIDADE': velocidade, 'PRESSAO_MARTELADOR': martelador,
                          'TEMPERATURA': np.full(240, 25.)}
                dados = pd.DataFrame({POINT: p + 1, **{
                    s: np.round(sinais[s] * config.FATORES_ESCALA[s]) for s in SENSORS}})
                dados[PROGRAM] = receita
                dados[WELD] = 500000 + k * 1000 + j
                dados[TIME] = horario
                dados['code ENTRY'] = 1
                dados['code EXIT'] = 1
                dados['MeasP'] = 240
                dados['THICKN_ENTRY'] = .8
                dados['THICKN_EXIT'] = .8
                dados['WIDTH ENTRY'] = 1200.
                dados['WIDTH EXIT'] = 1200.
                dados[SOURCE] = 'Simulado'
                blocos.append(dados)
            pontos = pd.concat(blocos, ignore_index=True)
            resumos.append(resumir(pontos, receita))
            escrever(writer, pontos, 'ponto')
        tabela = pd.concat(resumos, ignore_index=True)
        escrever(writer, tabela, 'resumo')
        livro = openpyxl.Workbook()
        aba = livro.active
        aba.append(['Dt. Início (PE)', 'Dt. Fim (PE)', 'Equipamento (PE)', 'Componente (PE)',
                    'Desc. Motivo Parada (PE)', 'Desc. Un. Resp. (PE)', 'Parada Esperada (PE)', 'Observação (PE)'])
        tipos = [('080', 'Unidade de soldagem', 'Evento simulado: oscilação no circuito de potência.'),
                 ('075', 'Clamp de entrada da máquina de solda', 'Evento simulado: ajuste do sensor de posição.'),
                 ('078', 'Carro da máquina', 'Evento simulado: inspeção do acionamento.'),
                 ('083', 'Refrigeração', 'Evento simulado: falha no chiller do retificador.')]
        for j in range(11):
            codigo, nome, nota = tipos[j % len(tipos)]
            t = inicio + pd.Timedelta(days=j * 4, hours=10)
            aba.append([t.to_pydatetime(), (t + pd.Timedelta(minutes=20 + j * 3)).to_pydatetime(),
                        'LZG1', f'{codigo} - {nome} (simulado)', 'MC-MANUTENÇÃO CORRETIVA',
                        'ME-DEMO', 'NÃO', nota])
        caminho = destino / 'paradas-simuladas.xlsx'
        livro.save(caminho)
        relatorio = validacao.validar(tabela, caminho)
        writer.add_key_value_metadata({'mavis_validacao': json.dumps(relatorio, allow_nan=False)})
    print(f'Base sintética criada em {destino}: {len(tabela)} soldas simuladas.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--saida', type=Path, required=True)
    gerar(parser.parse_args().saida)
