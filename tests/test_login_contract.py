"""Preserva a identidade visual aprovada e a autenticação solicitada."""
import hashlib
import json
from pathlib import Path


def test_login_aprovado_mantem_identidade_visual():
    root = Path(__file__).resolve().parents[1]
    reference = json.loads((root / 'design/login-aprovado.json').read_text())
    html = (root / 'web/dashboard.html').read_text()
    start = html.index('<aside class="login-intro">')
    end = html.index('</aside>', start) + len('</aside>')
    assert hashlib.sha256(html[start:end].encode()).hexdigest() == reference['intro_html_sha256']
    original = (root / 'design/login-aprovado.html').read_bytes()
    assert hashlib.sha256(original).hexdigest() == reference['login_html_sha256']


def test_login_somente_por_token():
    html = (Path(__file__).resolve().parents[1] / 'web/dashboard.html').read_text()
    section = html.split('<section id="login"', 1)[1].split('</section>', 1)[0]
    assert 'name="token"' in section
    assert 'type="email"' not in section
    assert 'name="senha"' not in section
    assert 'login-methods' not in section
