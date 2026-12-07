"""Aplicação local MAVIS com API e interface servidas pela mesma origem."""
from datetime import date
import hmac
import os
from pathlib import Path
import secrets
import time
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from plotly.offline import get_plotlyjs
from pydantic import BaseModel, SecretStr
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import config, executivo, indicadores, monitor_tendencias
from .weld_store import CONTEXT, COUNT, PROGRAM, TIME, BaseAtualizadaError, Historico, abrir_historico

WEB_DIR = config.BASE_DIR / "web"
SESSION_COOKIE = "mavis_session"
SESSION_TTL = 12 * 60 * 60
LOOPBACK = {"127.0.0.1", "::1", "localhost"}
UNIDADES = {
    "CORRENTE": "kA", "VELOCIDADE": "m/min", "PRESSAO_SOLDA": "kN",
    "PRESSAO_MARTELADOR": "kN", "TEMPERATURA": "°C",
}


class Credencial(BaseModel):
    senha: SecretStr


def filtros(
    receita: Annotated[int | None, Query(gt=0)] = None,
    entrada: int | None = None,
    saida: int | None = None,
    inicio: date | None = None,
    fim: date | None = None,
) -> dict:
    if inicio is not None and fim is not None and inicio > fim:
        raise HTTPException(422, "A data inicial deve vir antes da data final.")
    return dict(receita=receita, entrada=entrada, saida=saida, inicio=inicio, fim=fim)


def create_app(
    caminho: Path | None = None, senhas: tuple[str, ...] | None = None,
    hosts: list[str] | None = None,
) -> FastAPI:
    base = caminho or Path(os.getenv("MAVIS_PARQUET") or config.DATA_DIR / "soldas.parquet")
    if senhas is None:
        senhas = tuple(s.strip() for s in os.getenv("VALID_PASSWORDS", "").split(",") if s.strip())
    chave = (os.getenv("MAVIS_SESSION_SECRET") or secrets.token_hex(32)).encode()
    hosts = hosts or [*sorted(LOOPBACK - {"::1"}), *(
        host.strip() for host in os.getenv("MAVIS_ALLOWED_HOSTS", "").split(",") if host.strip()
    )]
    api = FastAPI(title="MAVIS", docs_url=None, redoc_url=None, openapi_url=None)
    api.add_middleware(GZipMiddleware, minimum_size=1024)
    api.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)

    @api.middleware("http")
    async def headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def assinatura(mensagem: str) -> str:
        return hmac.digest(chave, mensagem.encode(), "sha256").hex()

    def tem_acesso(request: Request) -> bool:
        if not senhas:
            return bool(request.client and request.client.host in LOOPBACK and request.url.hostname in LOOPBACK)
        token = request.cookies.get(SESSION_COOKIE, "")
        limite, _, codigo = token.partition(".")
        if not limite.isdecimal() or len(limite) > 12 or not codigo.isascii():
            return False
        return int(limite) > time.time() and hmac.compare_digest(codigo, assinatura(limite))

    def acesso(request: Request):
        if not tem_acesso(request):
            raise HTTPException(401, "Acesso restrito. Entre para consultar a base.")

    def historico(_: Annotated[None, Depends(acesso)]) -> Historico:
        try:
            return abrir_historico(base)
        except FileNotFoundError as erro:
            raise HTTPException(503, "Base indisponível. Execute python -m scripts.importar_soldas.") from erro
        except (OSError, ValueError) as erro:
            raise HTTPException(503, "Não foi possível abrir a base. Confira a versão do Parquet.") from erro
        except BaseAtualizadaError as erro:
            raise HTTPException(409, str(erro)) from erro

    def sensor_habilitado(sensor: str = "CORRENTE") -> str:
        if sensor not in config.NOMES_SENSORES or sensor in config.SENSORES_INDISPONIVEIS:
            raise HTTPException(422, "Sensor inválido ou indisponível.")
        return sensor

    def sensores_habilitados() -> tuple[str, ...]:
        return tuple(chave for chave in config.NOMES_SENSORES if chave not in config.SENSORES_INDISPONIVEIS)

    @api.get("/api/sessao")
    def sessao(request: Request):
        return {"autorizado": tem_acesso(request), "senha_configurada": bool(senhas)}

    @api.post("/api/sessao")
    def entrar(credencial: Credencial, request: Request, response: Response):
        if not senhas:
            raise HTTPException(503, "Configure VALID_PASSWORDS para permitir acesso por senha.")
        senha = credencial.senha.get_secret_value().encode()
        if not any(hmac.compare_digest(senha, valida.encode()) for valida in senhas):
            raise HTTPException(401, "Senha inválida.")
        limite = str(int(time.time()) + SESSION_TTL)
        response.set_cookie(
            SESSION_COOKIE, f"{limite}.{assinatura(limite)}", max_age=SESSION_TTL,
            httponly=True, samesite="strict", secure=request.url.scheme == "https",
        )
        return {"autorizado": True}

    @api.delete("/api/sessao")
    def sair(response: Response):
        response.delete_cookie(SESSION_COOKIE)
        return {"autorizado": False}

    @api.get("/api/catalogo")
    def catalogo(store: Annotated[Historico, Depends(historico)]):
        receitas = []
        for receita, grupo in store.resumos.groupby(PROGRAM):
            receitas.append({
                "id": int(receita), "soldas": len(grupo),
                "inicio": grupo[TIME].min().date().isoformat(),
                "fim": grupo[TIME].max().date().isoformat(),
                "entradas": [int(v) for v in sorted(grupo[CONTEXT[0]].dropna().unique())],
                "saidas": [int(v) for v in sorted(grupo[CONTEXT[1]].dropna().unique())],
            })
        dados = store.resumos
        return {
            "receitas": receitas, "soldas": len(dados),
            "inicio": dados[TIME].min().date().isoformat(), "fim": dados[TIME].max().date().isoformat(),
            "sensores": [
                {"id": id_, "nome": config.NOMES_SENSORES[id_].rsplit(" (", 1)[0],
                 "unidade": UNIDADES[id_], "cor": config.CORES[id_]}
                for id_ in sensores_habilitados()
            ],
        }

    @api.get("/api/tendencia")
    def tendencia(
        store: Annotated[Historico, Depends(historico)],
        selecao: Annotated[dict, Depends(filtros)],
        sensor: Annotated[str, Depends(sensor_habilitado)],
        periodo: Literal["dia", "semana", "mes", "ano"] = "dia",
        metrica: Literal["nivel", "oscilacao"] = "nivel",
    ):
        return indicadores.tendencia(store.soldas(**selecao), sensor, periodo, metrica)

    @api.get("/api/painel")
    def painel(
        store: Annotated[Historico, Depends(historico)],
        selecao: Annotated[dict, Depends(filtros)],
        periodo: Literal["dia", "semana", "mes", "ano"] = "mes",
    ):
        dados = store.soldas(**selecao)
        com_curva = dados.loc[dados[COUNT].gt(0)]
        recentes = com_curva if not com_curva.empty else dados
        return {
            "soldas": len(dados),
            "com_curva": len(com_curva),
            "recentes": [indicadores.registro(solda) for _, solda in recentes.tail(6).iloc[::-1].iterrows()],
            "tendencias": {
                sensor: {metrica: indicadores.tendencia(dados, sensor, periodo, metrica)
                         for metrica in ("nivel", "oscilacao")}
                for sensor in sensores_habilitados()
            },
        }

    @api.get("/api/painel/tendencias")
    def tendencias_painel(
        store: Annotated[Historico, Depends(historico)],
        selecao: Annotated[dict, Depends(filtros)],
        solda: Annotated[int | None, Query(gt=0)] = None,
    ):
        dados = store.soldas(**selecao)
        if solda is not None and (solda not in dados.index or not dados.at[solda, COUNT]):
            raise HTTPException(404, "Solda com curva fora do recorte informado.")
        try:
            return JSONResponse(monitor_tendencias.montar(store, dados, sensores_habilitados(), solda))
        except BaseAtualizadaError as erro:
            raise HTTPException(409, str(erro)) from erro

    @api.get("/api/validacao")
    def validacao(store: Annotated[Historico, Depends(historico)]):
        return store.validacao or {"estado": "sem_registros"}

    @api.get("/api/painel/executivo")
    def painel_executivo(
        store: Annotated[Historico, Depends(historico)],
        selecao: Annotated[dict, Depends(filtros)],
        solda: Annotated[int | None, Query(gt=0)] = None,
    ):
        dados = store.soldas(**selecao)
        if solda is not None and (solda not in dados.index or not dados.at[solda, COUNT]):
            raise HTTPException(404, "Solda com curva fora do recorte informado.")
        try:
            return JSONResponse(executivo.painel(store, dados, sensores_habilitados(), solda))
        except BaseAtualizadaError as erro:
            raise HTTPException(409, str(erro)) from erro

    @api.get("/api/manutencao")
    def manutencao(_: Annotated[Historico, Depends(historico)]):
        caminho = Path(os.getenv("MAVIS_PARADAS") or config.DATA_DIR / "Copiar de Lista de paradas LZC.xlsx")
        try:
            return executivo.manutencao(caminho)
        except (OSError, ValueError) as erro:
            raise HTTPException(503, "Não foi possível consultar o arquivo de paradas.") from erro

    @api.get("/api/soldas")
    def listar(
        store: Annotated[Historico, Depends(historico)],
        selecao: Annotated[dict, Depends(filtros)],
        pagina: Annotated[int, Query(ge=1)] = 1,
        tamanho: Annotated[int, Query(ge=1, le=100)] = 25,
        numero: Annotated[int | None, Query(gt=0)] = None,
    ):
        dados = store.soldas(**selecao)
        if numero is not None:
            dados = dados.loc[dados.index == numero]
        deslocamento = (pagina - 1) * tamanho
        return {
            "total": len(dados),
            "soldas": [indicadores.registro(solda) for _, solda in
                       dados.iloc[::-1].iloc[deslocamento:deslocamento + tamanho].iterrows()],
        }

    @api.get("/api/soldas/{numero}")
    def solda(
        numero: int, store: Annotated[Historico, Depends(historico)],
        sensor: Annotated[str, Depends(sensor_habilitado)],
    ):
        if numero not in store.resumos.index:
            raise HTTPException(404, "Solda não encontrada.")
        try:
            return indicadores.analisar_solda(store, numero, sensor)
        except BaseAtualizadaError as erro:
            raise HTTPException(409, str(erro)) from erro

    @api.get("/api/soldas/{numero}/painel")
    def painel_solda(numero: int, store: Annotated[Historico, Depends(historico)]):
        if numero not in store.resumos.index:
            raise HTTPException(404, "Solda não encontrada.")
        try:
            return indicadores.analisar_sensores(store, numero, sensores_habilitados())
        except BaseAtualizadaError as erro:
            raise HTTPException(409, str(erro)) from erro

    @api.get("/api/soldas/{numero}/mapa")
    def mapa(
        numero: int, store: Annotated[Historico, Depends(historico)],
        sensor: Annotated[str, Depends(sensor_habilitado)],
    ):
        if numero not in store.resumos.index or not store.resumos.at[numero, COUNT]:
            raise HTTPException(404, "Curva da solda não encontrada.")
        try:
            return monitor_tendencias.mapa_curvas(store, numero, sensor)
        except BaseAtualizadaError as erro:
            raise HTTPException(409, str(erro)) from erro

    @api.get("/assets/mavis.png", include_in_schema=False)
    def logo():
        return FileResponse(config.ASSETS_DIR / "images" / "logo.png")

    @api.get("/assets/plotly.js", include_in_schema=False)
    def plotly():
        return Response(get_plotlyjs(), media_type="application/javascript",
                        headers={"Cache-Control": "public, max-age=86400"})

    @api.get("/", include_in_schema=False)
    def dashboard():
        return FileResponse(WEB_DIR / "dashboard.html")

    @api.get("/soldas", include_in_schema=False)
    @api.get("/soldas/{numero:int}", include_in_schema=False)
    def pagina():
        return FileResponse(WEB_DIR / "index.html")

    api.mount("/static", StaticFiles(directory=WEB_DIR, check_dir=False), name="static")
    return api


app = create_app()
