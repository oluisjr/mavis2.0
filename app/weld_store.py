"""Contrato e leitura da base Parquet usada pela aplicação."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import json
from pathlib import Path

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from . import config

PROGRAM = "PROGRAM_Nº"
WELD = "WELDNº"
TIME = "DATAHORA"
POINT = "ID_PONTO"
RECORD = "REGISTRO"
SOURCE = "ORIGEM"
COUNT = "PONTOS"
CONTEXT = ("code ENTRY", "code EXIT", "MeasP")
OPTIONAL = ("THICKN_ENTRY", "THICKN_EXIT", "WIDTH ENTRY", "WIDTH EXIT")
SENSORS = tuple(config.NOMES_SENSORES)
IDENTITY = (PROGRAM, WELD, TIME, *CONTEXT, *OPTIONAL, SOURCE)
WIDTHS = tuple(f"{sensor}__faixa90" for sensor in SENSORS)
PEAKS = tuple(f"{sensor}__{medida}" for sensor in SENSORS for medida in ("pico99", "pico_max"))
SCHEMA = pa.schema([
    (PROGRAM, pa.int32()), (WELD, pa.int64()), (TIME, pa.timestamp("ms")),
    ("code ENTRY", pa.int32()), ("code EXIT", pa.int32()), ("MeasP", pa.int32()),
    *((name, pa.float64()) for name in OPTIONAL),
    (SOURCE, pa.string()), (RECORD, pa.string()), (POINT, pa.int32()), (COUNT, pa.int32()),
    *((name, pa.float64()) for name in (*SENSORS, *WIDTHS, *PEAKS)),
], metadata={b"mavis_schema": b"2"})
SUMMARY_COLUMNS = [*IDENTITY, COUNT, *SENSORS, *WIDTHS]


class BaseAtualizadaError(RuntimeError):
    """A importação publicou uma versão da base durante a leitura."""


def versao(caminho: Path) -> tuple[int, int, int]:
    info = caminho.stat()
    return info.st_ino, info.st_mtime_ns, info.st_size


@dataclass(frozen=True)
class Historico:
    caminho: Path
    versao: tuple[int, int, int]
    resumos: pd.DataFrame
    validacao: dict | None = None

    def soldas(self, receita=None, entrada=None, saida=None, inicio=None, fim=None) -> pd.DataFrame:
        dados = self.resumos
        for coluna, valor in zip((PROGRAM, *CONTEXT[:2]), (receita, entrada, saida)):
            if valor is not None:
                dados = dados.loc[dados[coluna].eq(valor)]
        if inicio is not None:
            dados = dados.loc[dados[TIME] >= pd.Timestamp(inicio)]
        if fim is not None:
            dados = dados.loc[dados[TIME].dt.date <= fim]
        return dados

    def pontos(self, receita: int, soldas: pd.DataFrame | None = None) -> pd.DataFrame:
        filtros = [(RECORD, "=", "ponto"), (PROGRAM, "=", receita)]
        if soldas is not None:
            filtros.extend([
                (WELD, "in", [int(weld) for weld in soldas.index]),
                (TIME, ">=", soldas[TIME].min().to_pydatetime()),
                (TIME, "<=", soldas[TIME].max().to_pydatetime()),
            ])
        colunas = [*IDENTITY, POINT, *SENSORS]
        pontos = pq.read_table(self.caminho, columns=colunas, filters=filtros).to_pandas()
        if versao(self.caminho) != self.versao:
            raise BaseAtualizadaError("A base foi atualizada. Tente a consulta novamente.")
        for sensor in SENSORS:
            pontos[sensor] = pontos[sensor] / config.FATORES_ESCALA[sensor]
        return pontos.sort_values([TIME, WELD, POINT], kind="stable").reset_index(drop=True)


@lru_cache(maxsize=2)
def _abrir(caminho: Path, identificador: tuple[int, int, int]) -> Historico:
    schema = pq.read_schema(caminho)
    if (schema.metadata or {}).get(b"mavis_schema") not in (b"1", b"2"):
        raise ValueError("Formato da base inválido. Gere o Parquet com o conversor do MAVIS.")
    picos = [coluna for coluna in PEAKS if coluna in schema.names]
    resumos = pq.read_table(
        caminho, columns=[*SUMMARY_COLUMNS, *picos], filters=[(RECORD, "=", "resumo")]
    ).to_pandas().sort_values([TIME, WELD], kind="stable").set_index(WELD, drop=False)
    relatorio = pq.read_metadata(caminho).metadata.get(b"mavis_validacao")
    if versao(caminho) != identificador:
        raise BaseAtualizadaError("A base foi atualizada. Tente a consulta novamente.")
    return Historico(caminho, identificador, resumos, json.loads(relatorio) if relatorio else None)


def abrir_historico(caminho: Path) -> Historico:
    return _abrir(caminho, versao(caminho))
