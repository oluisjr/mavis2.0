"""Sincroniza lotes validados em uma transação, com exclusão mútua e conferência."""
import argparse
import hashlib
import json
import os
from pathlib import Path


BUNDLE_FORMAT = 'mavis-supabase-staging-v2'


def checked_bytes(folder: Path, name: str, manifest: dict):
    path = folder / name
    if path.name != name or path.suffix != '.sql' or not path.resolve().is_relative_to(folder.resolve()):
        raise ValueError('Nome de lote inválido no manifesto.')
    content = path.read_bytes()
    if len(content) > 2_000_000:
        raise ValueError(f'O lote {name} excede 2 MB.')
    if hashlib.sha256(content).hexdigest() != manifest['sha256'].get(name):
        raise ValueError(f'O checksum do lote {name} diverge do manifesto. Refaça a preparação.')
    return content


def validate(folder: Path):
    manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
    if manifest.get('format') != BUNDLE_FORMAT:
        raise ValueError('Gere os lotes com a versão atual do pipeline.')
    names = ['stage.sql', *manifest['files'], 'publish.sql', 'metadata.sql']
    if 'maintenance.sql' in manifest['sha256']:
        names.append('maintenance.sql')
    for name in names:
        checked_bytes(folder, name, manifest)
    return manifest, names


def synchronize(folder: Path):
    manifest, names = validate(folder)
    connection_url = os.environ.get('MAVIS_DATABASE_URL')
    if not connection_url:
        raise ValueError('Configure MAVIS_DATABASE_URL no ambiente do operador. A conexão administrativa nunca deve ficar no site ou no repositório.')
    import psycopg
    with psycopg.connect(connection_url, connect_timeout=20, sslmode='verify-full', sslrootcert='system') as connection:
        with connection.cursor() as cursor:
            cursor.execute("select pg_try_advisory_xact_lock(hashtext('mavis-import'))")
            if not cursor.fetchone()[0]:
                raise ValueError('Outra importação do MAVIS está em andamento.')
            for name in names:
                cursor.execute(checked_bytes(folder, name, manifest).decode('utf-8'), prepare=False)
            cursor.execute('select count(*),coalesce(sum(points),0) from public.mavis_welds')
            welds, points = cursor.fetchone()
            cursor.execute('select count(*) from public.mavis_curves')
            curves = cursor.fetchone()[0]
            if (welds, points, curves) != (manifest['welds'], manifest['points'], manifest['curves']):
                raise ValueError('As contagens divergem da base consolidada. A transação será desfeita. Faça a união com a base completa antes de sincronizar.')
            pipeline = folder / 'pipeline.json'
            if pipeline.exists():
                value = json.loads(pipeline.read_text(encoding='utf-8'))
                cursor.execute("insert into public.mavis_meta(key,value) values ('pipeline',%s::jsonb) on conflict(key) do update set value=excluded.value", (json.dumps(value, ensure_ascii=False, allow_nan=False),))
    return {'soldas': welds, 'curvas': curves, 'pontos': points}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lotes', type=Path, required=True)
    parser.add_argument('--verificar', action='store_true', help='Verifica os checksums sem conectar ao banco.')
    args = parser.parse_args()
    try:
        result = validate(args.lotes)[0] if args.verificar else synchronize(args.lotes)
    except (ValueError, OSError, KeyError) as error:
        parser.exit(1, f'Sincronização interrompida: {error}\n')
    print('Validação concluída.' if args.verificar else f"Supabase atualizado: {result['soldas']} soldas e {result['pontos']} pontos.")
