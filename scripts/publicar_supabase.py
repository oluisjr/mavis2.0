"""Publica somente o cliente autenticado; os dados permanecem no Supabase."""
import argparse
import json
import hashlib
from pathlib import Path
import re
import shutil
from plotly.offline import get_plotlyjs
from app import config


def publish(destination: Path, url: str, key: str, otp_ready=False):
    if not url.startswith('https://') or not key.startswith('sb_publishable_'):
        raise ValueError('Use a URL HTTPS e a chave publicável do Supabase. Chaves secretas não são aceitas.')
    destination.mkdir(parents=True, exist_ok=True)
    # Não distribui snapshots, payloads ou cenários em uma publicação operacional.
    if (destination / 'data').exists():
        shutil.rmtree(destination / 'data')
    for folder in ('static', 'assets'):
        (destination / folder).mkdir(exist_ok=True)
    names = ('dashboard.js', 'liquid.css', 'charts.js', 'comparisons.js', 'recipe-panel.js', 'operator-insights.js', 'ui.js', 'supabase-api.js', 'supabase-analytics.js')
    site_url='https://oluisjr.github.io/mavis2.0/docs/'
    settings={'url':url,'key':key,'siteUrl':site_url,'otpReady':otp_ready}
    version = hashlib.sha256(b''.join((config.BASE_DIR / 'web' / name).read_bytes() for name in names) + (config.BASE_DIR / 'web/vendor/supabase.js').read_bytes() + json.dumps(settings).encode()).hexdigest()[:12]
    for name in names:
        source = (config.BASE_DIR / 'web' / name).read_text(encoding='utf-8')
        if name.endswith('.js'):
            # Atualiza também imports transitivos: uma ui.js antiga não pode
            # encaminhar o cliente novo para a API de demonstração em cache.
            source = re.sub(r'''((?:from\s+|import\(\s*)["'])(\./[^"']+)(["'])''', lambda m: m[1] + m[2] + '?v=' + version + m[3], source)
        (destination / 'static' / name).write_text(source, encoding='utf-8')
    shutil.copytree(config.BASE_DIR / 'web/vendor', destination / 'static/vendor', dirs_exist_ok=True)
    (destination / 'static/pages-api.js').unlink(missing_ok=True)
    shutil.copy2(config.ASSETS_DIR / 'images/logo.png', destination / 'assets/mavis.png')
    (destination / 'assets/plotly.js').write_text(get_plotlyjs(), encoding='utf-8')
    (destination / 'supabase-config.js').write_text('window.MAVIS_SUPABASE = ' + json.dumps(settings) + ';\n')
    html = (config.BASE_DIR / 'web/dashboard.html').read_text(encoding='utf-8')
    for kind in ('src', 'href'):
        for folder in ('assets', 'static'):
            html = html.replace(f'{kind}="/{folder}/', f'{kind}="./{folder}/')
    html = html.replace('class="brand" href="/"', 'class="brand" href="./"')
    html = html.replace('<script type="module"', '<script src="./supabase-config.js"></script>\n    <script type="module"')
    html = re.sub(r'((?:src|href)="\./(?:static/[^"?]+|supabase-config\.js))"', lambda m: m[1] + '?v=' + version + '"', html)
    (destination / 'index.html').write_text(html, encoding='utf-8')
    (destination / '.nojekyll').write_text('')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--saida', type=Path, default=config.BASE_DIR / 'docs')
    p.add_argument('--url', required=True)
    p.add_argument('--chave-publicavel', required=True)
    p.add_argument('--otp-pronto',action='store_true',help='Habilitar somente após salvar os modelos de e-mail com {{ .Token }} e a URL pública no projeto.')
    args = p.parse_args()
    publish(args.saida, args.url, args.chave_publicavel, args.otp_pronto)
