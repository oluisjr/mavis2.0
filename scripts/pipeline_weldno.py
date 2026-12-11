"""Ingestão auditável dos WeldNo TXT e estatística por receita/contexto."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import pandas as pd
import pyarrow.parquet as pq

from app.recipe_analytics import analyze, VERSION
from app.weld_store import abrir_historico, WELD, POINT, RECORD, SENSORS, IDENTITY, SOURCE, SCHEMA
from scripts.importar_soldas import PMS_BUFFER, importar, ler_cabecalho, ler_pontos


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def discover():
    home = Path.home()
    candidates = [home / desktop / 'weldno' for desktop in ('Desktop', 'Área de Trabalho', 'OneDrive/Desktop', 'OneDrive/Área de Trabalho')]
    candidates += [Path.cwd() / 'weldno']
    found = [p for p in candidates if p.is_dir()]
    if len(found) != 1:
        raise ValueError('Informe --txt com a pasta weldno ou seu ZIP. A Área de Trabalho de outro computador não é acessível por este processo.')
    return found[0]


def extract_zip(source, destination):
    with ZipFile(source) as archive:
        items = archive.infolist()
        if len(items) > 100_000 or sum(i.file_size for i in items) > 2_000_000_000:
            raise ValueError('ZIP excede o limite de 100 mil arquivos ou 2 GB descompactados.')
        for item in items:
            target = (destination / item.filename).resolve()
            if not target.is_relative_to(destination.resolve()) or (item.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError('ZIP contém caminho externo ou link simbólico.')
        archive.extractall(destination)


def audit(source: Path, destination: Path):
    records, by_id = [], {}
    files = sorted(p for p in source.rglob('*') if p.is_file() and p.suffix.lower() == '.txt')
    for path in files:
        record = {'arquivo': str(path.relative_to(source)), 'bytes': path.stat().st_size, 'sha256': sha256(path)}
        records.append(record)
        try:
            if path.name.lower() != PMS_BUFFER and not re.fullmatch(r'weldno_\d+\.txt', path.name, re.I):
                raise ValueError('Use arquivos WeldNo_NUMERO.txt ou PMS-DATA-BUFF.txt.')
            header = ler_cabecalho(path)
            points = ler_pontos(path, header)
            identifier = int(header[WELD])
            record.update(solda=identifier, pontos=len(points), estado='valido')
            canonical = hashlib.sha256(path.read_bytes().replace(b'\r\n', b'\n').strip()).hexdigest()
            if identifier in by_id:
                previous, previous_hash = by_id[identifier]
                if canonical == previous_hash:
                    record['estado'] = 'duplicado'
                    record['duplicado_de'] = previous['arquivo']
                    continue
                previous['estado'] = 'conflito'
                record.update(estado='conflito', erro='Conteúdos diferentes para o mesmo identificador de solda.')
                (destination / f'WeldNo_{identifier}.txt').unlink(missing_ok=True)
                continue
            by_id[identifier] = (record, canonical)
            shutil.copyfile(path, destination / f'WeldNo_{identifier}.txt')
        except (ValueError, OSError, UnicodeError) as error:
            record.update(estado='rejeitado', erro=str(error))
    if not files:
        raise ValueError('Nenhum TXT foi encontrado na origem.')
    return records


def write_report(base: Path, destination: Path):
    report = analyze(abrir_historico(base).resumos.reset_index(drop=True))
    (destination / 'receitas.json').write_text(json.dumps(report, ensure_ascii=False, allow_nan=False), encoding='utf-8')
    with (destination / 'indicadores.csv').open('w', newline='', encoding='utf-8-sig') as stream:
        fields = ['receita', 'contexto', 'sensor', 'n', 'media', 'desvio_padrao', 'cv_percentual', 'percentual', 'fora', 'estado', 'texto']
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        for recipe in report['receitas']:
            for context in recipe['contextos']:
                for sensor, stats in context['sensores'].items():
                    writer.writerow({'receita': recipe['receita'], 'contexto': json.dumps(context['contexto']), 'sensor': sensor,
                                     **{k: stats.get(k) for k in fields[3:]}})
    lines = ['# MAVIS — relatório por receita', '', report['metodo'], '', report['limites'], '']
    for recipe in report['receitas']:
        lines += [f"## Receita {recipe['receita']} · {recipe['soldas']} soldas · {len(recipe['contextos'])} contextos", '']
        for context in recipe['contextos']:
            lines += [f"Contexto {json.dumps(context['contexto'], ensure_ascii=False)} · até {context['fim']}", '']
            lines.extend('- ' + stats['texto'] for stats in context['sensores'].values())
            lines.append('')
    (destination / 'resumo.md').write_text('\n'.join(lines), encoding='utf-8')
    return report


def merge_base(previous: Path, incoming: Path, destination: Path):
    """Acrescenta soldas; repetições precisam preservar aquisição e contexto."""
    from pyarrow import Table

    old, new = abrir_historico(previous), abrir_historico(incoming)
    repeated = sorted(set(old.resumos[WELD]) & set(new.resumos[WELD]))
    columns = [c for c in IDENTITY if c != SOURCE] + [POINT, *SENSORS]
    for start in range(0, len(repeated), 100):
        ids = repeated[start:start + 100]
        filters = [(WELD, 'in', ids), (RECORD, '=', 'ponto')]
        frames = [pq.read_table(p, columns=columns, filters=filters).to_pandas().sort_values([WELD, POINT]).reset_index(drop=True)
                  for p in (previous, incoming)]
        try:
            pd.testing.assert_frame_equal(*frames, check_dtype=False, check_exact=True)
        except AssertionError as error:
            raise ValueError('Conflito com a base anterior: uma solda repetida alterou os pontos ou o contexto. A base anterior foi preservada.') from error
    incoming_ids = set(new.resumos[WELD]) - set(repeated)
    if not incoming_ids:
        shutil.copyfile(previous, destination)
        return
    metadata = pq.ParquetFile(previous).schema_arrow.metadata
    with pq.ParquetWriter(destination, SCHEMA.with_metadata(metadata), compression='zstd') as writer:
        for batch in pq.ParquetFile(previous).iter_batches(batch_size=64000):
            writer.write_table(Table.from_batches([batch], schema=SCHEMA))
        for batch in pq.ParquetFile(incoming).iter_batches(batch_size=64000):
            frame = batch.to_pandas()
            additions = frame.loc[frame[WELD].isin(incoming_ids)]
            if not additions.empty:
                writer.write_table(Table.from_pandas(additions, schema=SCHEMA, preserve_index=False))
    expected = len(old.resumos) + len(incoming_ids)
    if len(abrir_historico(destination).resumos) != expected:
        raise ValueError('A contagem da união das bases divergiu do esperado.')


def run(source: Path | None, base: Path | None, output: Path, allow_valid=False,
        previous: Path | None = None, stops: Path | None = None, prepare_remote=False,
        previous_stops=()):
    if prepare_remote and stops is None:
        raise ValueError('Informe --paradas para preparar a atualização do Supabase.')
    output.mkdir(parents=True, exist_ok=True)
    manifest = {'versao': VERSION, 'arquivos': [], 'estado': 'iniciado'}
    with TemporaryDirectory(prefix='mavis-weldno-') as temporary:
        temp = Path(temporary)
        if base is None:
            source = source or discover()
            if source.is_file() and source.suffix.lower() == '.zip':
                folder = temp / 'extraidos'
                folder.mkdir()
                extract_zip(source, folder)
            elif source.is_dir():
                folder = source
            else:
                raise ValueError('A origem precisa ser uma pasta ou um ZIP existente.')
            staged = temp / 'validos'
            staged.mkdir()
            manifest['arquivos'] = audit(folder, staged)
            invalid = [r for r in manifest['arquivos'] if r['estado'] in ('rejeitado', 'conflito')]
            manifest['rejeitados'] = len(invalid)
            if invalid and not allow_valid:
                manifest['estado'] = 'bloqueado_por_validacao'
                (output / 'proveniencia.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
                raise ValueError(f'{len(invalid)} arquivo(s) rejeitado(s) ou conflitante(s). Consulte proveniencia.json. A base anterior foi preservada.')
            empty = temp / 'legado'
            empty.mkdir()
            candidate = temp / 'novas.parquet'
            manifest['contagens_entrada'] = importar(staged, empty, None, candidate)
            if previous is not None:
                manifest['base_anterior_sha256'] = sha256(previous)
                combined = temp / 'consolidada.parquet'
                merge_base(previous, candidate, combined)
                candidate = combined
            base = candidate
        if stops is not None:
            # Recalibra a união completa com corte temporal; preserva o teste posterior.
            from app.validacao import validar
            from pyarrow import Table
            validation = validar(abrir_historico(base).resumos.reset_index(drop=True), stops)
            calibrated = temp / 'calibrada.parquet'
            metadata = dict(pq.ParquetFile(base).schema_arrow.metadata or {})
            metadata[b'mavis_validacao'] = json.dumps(validation, allow_nan=False).encode()
            with pq.ParquetWriter(calibrated, SCHEMA.with_metadata(metadata), compression='zstd') as writer:
                for batch in pq.ParquetFile(base).iter_batches(batch_size=64000):
                    writer.write_table(Table.from_batches([batch], schema=SCHEMA))
            base = calibrated
        manifest['base_sha256'] = sha256(base)
        report = write_report(base, output)
        manifest.update(estado='concluido', soldas=report['soldas'], receitas=len(report['receitas']))
        manifest['execucao_id'] = hashlib.sha256((VERSION + manifest['base_sha256']).encode()).hexdigest()
        manifest['artefatos'] = {p.name: sha256(p) for p in output.iterdir() if p.name in ('receitas.json', 'indicadores.csv', 'resumo.md')}
        if prepare_remote:
            from scripts.preparar_supabase import preparar
            preparar(base, output / 'supabase', stops, paradas_anteriores=previous_stops)
            remote_manifest = output / 'supabase' / 'pipeline.json'
            remote_manifest.write_text(json.dumps(manifest, ensure_ascii=False, allow_nan=False), encoding='utf-8')
        if source is not None or stops is not None:
            # A publicação ocorre somente depois da validação e dos relatórios.
            pending = output / '.soldas.parquet.tmp'
            shutil.copyfile(base, pending)
            pending.replace(output / 'soldas.parquet')
        (output / 'auditorias').mkdir(exist_ok=True)
        (output / 'auditorias' / (manifest['execucao_id'] + '.json')).write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
        (output / 'proveniencia.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--txt', type=Path, help='Pasta weldno ou ZIP; procura na Área de Trabalho local quando omitido.')
    source.add_argument('--base', type=Path, help='Analisar uma base Parquet já consolidada.')
    parser.add_argument('--saida', type=Path, default=Path('data/pipeline'))
    parser.add_argument('--base-atual', type=Path, help='Une os novos TXT à base existente e bloqueia alterações de soldas repetidas.')
    parser.add_argument('--paradas', type=Path, help='Planilha de manutenção para calibração temporal e preparação do Supabase.')
    parser.add_argument('--paradas-anteriores', type=Path, action='append', default=[],
                        help='Inclui listas anteriores no histórico, preservando a lista principal para validar o aviso.')
    parser.add_argument('--supabase', action='store_true', help='Prepara lotes SQL verificáveis; a sincronização é uma etapa separada.')
    parser.add_argument('--sincronizar', action='store_true',
                        help='Prepara e sincroniza os lotes usando MAVIS_DATABASE_URL.')
    parser.add_argument('--aceitar-validos', action='store_true', help='Processar arquivos válidos mesmo havendo rejeições documentadas.')
    args = parser.parse_args()
    try:
        if args.base and args.base_atual:
            raise ValueError('--base-atual é usado com --txt; para somente analisar use --base.')
        result = run(args.txt, args.base, args.saida, args.aceitar_validos, args.base_atual,
                     args.paradas, args.supabase or args.sincronizar, args.paradas_anteriores)
        if args.sincronizar:
            from scripts.sincronizar_supabase import synchronize
            sync = synchronize(args.saida / 'supabase')
            print(f"Supabase conferido: {sync['soldas']} soldas, {sync['curvas']} curvas e {sync['pontos']} pontos.")
    except (ValueError, OSError) as error:
        parser.exit(1, f'Pipeline interrompido: {error}\n')
    print(f"Pipeline concluído: {result['soldas']} soldas, {result['receitas']} receitas. Relatórios em {args.saida}.")
