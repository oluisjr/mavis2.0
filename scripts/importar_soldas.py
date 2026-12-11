"""Consolida os TXT e o legado local em data/soldas.parquet."""
from __future__ import annotations

import argparse
import json
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from app.config import BASE_DIR, DATA_DIR
from app.weld_analysis import residuos_locais
from app.weld_store import (
    CONTEXT, COUNT, IDENTITY, OPTIONAL, POINT, PROGRAM, RECORD, SCHEMA,
    SENSORS, SOURCE, TIME, WELD, WIDTHS,
)

HEADER = {
    "Program No": (PROGRAM, int),
    "Weld No": (WELD, int),
    "MeasP": ("MeasP", int),
    "Mat. code Entry": ("code ENTRY", int),
    "Mat. code Exit": ("code EXIT", int),
    "Mat. thickn. Entry": ("THICKN_ENTRY", float),
    "Mat. thickn. Exit": ("THICKN_EXIT", float),
    "Mat. width Entry": ("WIDTH ENTRY", float),
    "Mat. width Exit": ("WIDTH EXIT", float),
}
PMS_BUFFER = "pms-data-buff.txt"
TXT_COLUMNS = (POINT, "VELOCIDADE", "CORRENTE", "PRESSAO_SOLDA", "TEMPERATURA", "PRESSAO_MARTELADOR")
POINT_COLUMNS = [*IDENTITY, POINT, *SENSORS]


def ler_cabecalho(caminho: Path) -> dict:
    campos = {}
    with caminho.open(encoding="utf-8-sig") as arquivo:
        for linha in arquivo:
            if "," in linha and "=" not in linha:
                break
            if "=" in linha:
                chave, valor = linha.split("=", maxsplit=1)
                campos[chave.strip()] = valor.strip()
    try:
        metadados = {nome: tipo(campos[chave]) for chave, (nome, tipo) in HEADER.items()}
        data = datetime.strptime(campos["Create Date"], "%Y/%m/%d").date()
        horario = datetime.strptime(campos["Create Time"].zfill(5), "%H:%M:%S" if
                                     campos["Create Time"].count(":") == 2 else "%H:%M").time()
        metadados[TIME] = datetime.combine(data, horario)
        if caminho.name.lower() not in (f"weldno_{metadados[WELD]}.txt", PMS_BUFFER):
            raise ValueError("o identificador do cabeçalho não corresponde ao nome do arquivo")
        if min(metadados[PROGRAM], metadados[WELD], metadados["MeasP"]) <= 0:
            raise ValueError("receita, solda e MeasP precisam ser positivos")
        return metadados
    except (ValueError, KeyError) as erro:
        raise ValueError(f"{caminho.name}: cabeçalho inválido ({erro})") from erro


def ler_pontos(caminho: Path, metadados: dict) -> pd.DataFrame:
    try:
        with caminho.open(encoding="utf-8-sig") as arquivo:
            linhas = [linha.strip() for linha in arquivo if linha.strip() and "=" not in linha]
        pontos = np.asarray([[int(valor) for valor in linha.split(",")] for linha in linhas])
        if pontos.shape != (metadados["MeasP"], len(TXT_COLUMNS)):
            raise ValueError("a quantidade de pontos ou colunas difere do esperado")
        if not np.array_equal(pontos[:, 0], np.arange(1, len(pontos) + 1)):
            raise ValueError("a sequência ID_PONTO está incompleta ou fora de ordem")
        return pd.DataFrame(pontos, columns=TXT_COLUMNS).assign(**metadados, **{SOURCE: "TXT"})
    except (ValueError, OverflowError) as erro:
        raise ValueError(f"{caminho.name}: {erro}") from erro


def indexar_txt(pasta: Path) -> dict[int, list[tuple[Path, dict]]]:
    por_receita = defaultdict(list)
    encontrados = {}
    for caminho in sorted(p for p in pasta.rglob('*') if p.is_file() and p.suffix.lower() == '.txt'
                          and (p.stem.lower().startswith('weldno_') or p.name.lower() == PMS_BUFFER)):
        cabecalho = ler_cabecalho(caminho)
        solda = cabecalho[WELD]
        if solda in encontrados:
            anterior = encontrados[solda]
            if caminho.read_bytes().strip().splitlines() != anterior.read_bytes().strip().splitlines():
                raise ValueError(f"Conflito entre TXT com a mesma solda: {anterior} e {caminho}")
            continue
        encontrados[solda] = caminho
        por_receita[cabecalho[PROGRAM]].append((caminho, cabecalho))
    return por_receita


def montar_receita(arquivos: list[tuple[Path, dict]], legado: Path | None) -> pd.DataFrame:
    if legado is None:
        return pd.concat([ler_pontos(path, cab) for path, cab in arquivos], ignore_index=True)

    colunas = [c for c in POINT_COLUMNS if c != SOURCE]
    antigo = pq.ParquetFile(legado).read(columns=colunas).to_pandas().assign(**{SOURCE: "Parquet"})
    if not arquivos:
        return antigo
    novo = pd.concat([ler_pontos(path, cab) for path, cab in arquivos], ignore_index=True)
    repetidos = set(novo[WELD]).intersection(antigo[WELD])
    if repetidos:
        anteriores = antigo.loc[antigo[WELD].isin(repetidos), colunas].sort_values([WELD, POINT])
        novos = novo.loc[novo[WELD].isin(repetidos), colunas].sort_values([WELD, POINT])
        try:
            pd.testing.assert_frame_equal(anteriores.reset_index(drop=True),
                                          novos.reset_index(drop=True), check_dtype=False)
        except AssertionError as erro:
            raise ValueError(f"Os dados detalhados de {legado.name} conflitam com os TXT.") from erro
        antigo = antigo.loc[~antigo[WELD].isin(repetidos)]
    return pd.concat([antigo, novo], ignore_index=True)


def resumir(pontos: pd.DataFrame, receita: int) -> pd.DataFrame:
    grupos = pontos.groupby(WELD, sort=False)
    metadados = pontos[list(IDENTITY)].drop_duplicates()
    if (metadados[[WELD, TIME, PROGRAM, *CONTEXT]].isna().any().any() or
            metadados[WELD].duplicated().any() or not metadados[PROGRAM].eq(receita).all()):
        raise ValueError(f"Receita {receita} contém metadados de solda inconsistentes.")
    resumos = metadados.set_index(WELD)
    contagem = grupos[POINT].agg(["size", "count", "min", "max"])
    if (pontos.duplicated([WELD, POINT]).any() or not contagem["min"].eq(1).all() or
            not contagem["size"].eq(contagem["count"]).all() or
            not contagem["max"].eq(contagem["size"]).all() or
            not resumos["MeasP"].eq(contagem["size"]).all()):
        raise ValueError(f"Receita {receita} contém soldas com pontos duplicados, ausentes ou inválidos.")
    resumos[COUNT] = contagem["size"]
    sinais = grupos[list(SENSORS)]
    resumos[list(SENSORS)] = sinais.mean()
    resumos[list(WIDTHS)] = (sinais.quantile(.95) - sinais.quantile(.05)).set_axis(WIDTHS, axis=1)
    for sensor in SENSORS:
        residuos = residuos_locais(pontos[sensor], pontos[WELD]).groupby(pontos[WELD], sort=False)
        resumos[f"{sensor}__pico99"] = residuos.quantile(.99)
        resumos[f"{sensor}__pico_max"] = residuos.max()
    return resumos.reset_index()


def resumos_excel(caminho: Path, soldas_detalhadas: set[int]) -> pd.DataFrame:
    colunas = {*IDENTITY, *SENSORS}
    dados = pd.read_excel(caminho, sheet_name="Dados Completos", usecols=lambda col: col in colunas)
    dados = dados.loc[~dados[WELD].isin(soldas_detalhadas)].copy()
    dados[TIME] = pd.to_datetime(dados[TIME], errors="raise")
    if dados[[WELD, PROGRAM, TIME]].isna().any().any() or dados[WELD].duplicated().any():
        raise ValueError("A aba Dados Completos tem soldas duplicadas ou sem identificador, receita ou data.")
    return dados.assign(**{SOURCE: "Excel", COUNT: 0})


def escrever(writer: pq.ParquetWriter, dados: pd.DataFrame, tipo: str) -> None:
    cols = dados.assign(**{RECORD: tipo}).reindex(columns=SCHEMA.names)
    tabela = pa.Table.from_pandas(cols, schema=SCHEMA, preserve_index=False)
    writer.write_table(tabela, row_group_size=64_000)


def importar(
    pasta_txt: Path, pasta_legado: Path, excel: Path | None, destino: Path, paradas: Path | None = None,
) -> dict[str, int]:
    txt = indexar_txt(pasta_txt)
    legados = {
        int(p.stem.rsplit("_", 1)[1]): p for p in pasta_legado.glob("dados_detalhados_*.parquet")
        if p.stem.rsplit("_", 1)[1].isdigit()
    }
    origens = {*legados.values(), *(path for arquivos in txt.values() for path, _ in arquivos)}
    if excel is not None:
        origens.add(excel)
    if paradas is not None:
        origens.add(paradas)
    if destino.resolve() in {p.resolve() for p in origens}:
        raise ValueError("O destino precisa ser diferente dos arquivos de origem.")
    if not txt and not legados and excel is None:
        raise ValueError("Nenhum arquivo de solda localizado nas origens informadas.")
    destino.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destino.parent, prefix=f".{destino.stem}-", suffix=".tmp", delete=False) as staged:
        temporario = Path(staged.name)
    resumos = []
    soldas = set()
    n_pontos = 0
    try:
        with pq.ParquetWriter(temporario, SCHEMA, compression="zstd", write_statistics=True) as writer:
            for receita in sorted(txt.keys() | legados.keys()):
                pontos = montar_receita(txt.get(receita, []), legados.get(receita))
                pontos = pontos.sort_values([TIME, WELD, POINT], kind="stable")
                resumo = resumir(pontos, receita)
                ids = set(resumo[WELD])
                if ids & soldas:
                    raise ValueError("O mesmo identificador de solda aparece em mais de uma receita.")
                soldas.update(ids)
                resumos.append(resumo)
                n_pontos += len(pontos)
                escrever(writer, pontos, "ponto")
            if excel is not None:
                resumos.append(resumos_excel(excel, soldas))
            tabela = pd.concat(resumos, ignore_index=True).sort_values([PROGRAM, TIME, WELD])
            if tabela.empty:
                raise ValueError("Nenhuma solda válida para consolidar.")
            escrever(writer, tabela, "resumo")
            if paradas is not None:
                from app.validacao import validar

                relatorio = validar(tabela, paradas)
                writer.add_key_value_metadata({"mavis_validacao": json.dumps(relatorio, allow_nan=False)})
        if pq.ParquetFile(temporario).metadata.num_rows != len(tabela) + n_pontos:
            raise ValueError("Contagem divergente no Parquet consolidado.")
        temporario.replace(destino)
    finally:
        temporario.unlink(missing_ok=True)
    return {"soldas": len(tabela), "com_curva": len(soldas), "pontos": n_pontos}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--txt", type=Path, default=BASE_DIR / "dados")
    parser.add_argument("--legado", type=Path, default=DATA_DIR)
    parser.add_argument("--excel", type=Path, help="Planilha legada a incluir na importação.")
    parser.add_argument("--paradas", type=Path, help="Histórico de paradas para a validação retrospectiva.")
    parser.add_argument("--sem-excel", action="store_true", help="Importar apenas as fontes com pontos.")
    parser.add_argument("--saida", type=Path, default=DATA_DIR / "soldas.parquet")
    args = parser.parse_args()
    excel_padrao = args.legado / "dados_resumidos_gerado.xlsx"
    excel = args.excel or (excel_padrao if excel_padrao.is_file() else None)
    try:
        paradas_padrao = args.legado / "Copiar de Lista de paradas LZC.xlsx"
        paradas = args.paradas or (paradas_padrao if paradas_padrao.is_file() else None)
        resultado = importar(args.txt, args.legado, None if args.sem_excel else excel, args.saida, paradas)
    except (OSError, ValueError, pa.ArrowException) as erro:
        parser.exit(1, f"Falha na importação: {erro}\n")
    print(f"Base publicada em {args.saida}")
    print(f"{resultado['soldas']} soldas, {resultado['com_curva']} com curva, {resultado['pontos']} pontos.")


if __name__ == "__main__":
    main()
