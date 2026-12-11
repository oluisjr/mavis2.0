"""Histórico de paradas da soldadora registrado nas planilhas da linha."""
from collections import defaultdict
from datetime import datetime, timedelta
from hashlib import sha256

import openpyxl

from .validacao import COMPONENTES_SOLDADORA, LINHA


def historico_paradas(caminhos):
    grupos = defaultdict(list)
    cobertura = []
    fingerprints = set()
    for caminho in caminhos:
        livro = openpyxl.load_workbook(caminho, read_only=True, data_only=True, keep_links=False)
        try:
            aba = livro.active
            aba.reset_dimensions()
            linhas = iter(aba.values)
            cabecalho = [str(c).strip() for c in next(linhas, ())]
            if not {"Dt. Início (PE)", "Dt. Fim (PE)", "Equipamento (PE)", "Componente (PE)"}.issubset(cabecalho):
                raise ValueError("A lista de paradas não tem as colunas esperadas.")
            intervalos = []
            for valores in linhas:
                row = dict(zip(cabecalho, valores))
                inicio, fim = row.get("Dt. Início (PE)"), row.get("Dt. Fim (PE)")
                if str(row.get("Equipamento (PE)", "")).strip().upper() != LINHA:
                    continue
                if not isinstance(inicio, datetime) or not isinstance(fim, datetime) or fim <= inicio:
                    continue
                intervalos.append((inicio, fim))
                componente = str(row.get("Componente (PE)") or "").strip()
                codigo = componente[:3]
                if codigo not in COMPONENTES_SOLDADORA:
                    continue
                motivo = str(row.get("Desc. Motivo Parada (PE)") or "Sem motivo informado").strip()
                nota = str(row.get("Observação (PE)") or "").strip()
                assinatura = (codigo, inicio, fim, motivo, nota)
                if assinatura in fingerprints:
                    continue
                fingerprints.add(assinatura)
                responsavel = str(row.get("Desc. Un. Resp. (PE)") or "").strip().upper()
                esperada = str(row.get("Parada Esperada (PE)") or "").strip().upper()
                corretiva = "CORRETIVA" in motivo.upper() and responsavel.startswith("ME-") and esperada in {"NAO", "NÃO"}
                grupos[codigo].append((inicio, fim, componente[3:].lstrip(" -"), motivo, nota, corretiva))
            if intervalos:
                cobertura.append({
                    "inicio": min(i for i, _ in intervalos).date().isoformat(),
                    "fim": max(f for _, f in intervalos).date().isoformat(),
                })
        finally:
            livro.close()

    episodios = []
    componentes = []
    for codigo, registros in grupos.items():
        acumulado = []
        for inicio, fim, nome, motivo, nota, corretiva in sorted(registros):
            se_toca = acumulado and inicio <= acumulado[-1]["fim"] + timedelta(seconds=1)
            if se_toca:
                atual = acumulado[-1]
                atual["fim"] = max(atual["fim"], fim)
                atual["corretiva_eletrica"] = atual["corretiva_eletrica"] or corretiva
            else:
                atual = {"codigo": codigo, "nome": nome, "inicio": inicio, "fim": fim,
                         "motivos": [], "notas": [], "corretiva_eletrica": corretiva}
                acumulado.append(atual)
            if motivo not in atual["motivos"]:
                atual["motivos"].append(motivo)
            if nota and nota not in atual["notas"]:
                atual["notas"].append(nota)

        for episodio in acumulado:
            episodio["minutos"] = round((episodio["fim"] - episodio["inicio"]).total_seconds() / 60, 2)
            episodio["inicio"] = episodio["inicio"].isoformat(timespec="milliseconds")
            episodio["fim"] = episodio["fim"].isoformat(timespec="milliseconds")
            chave = f"{codigo}|{episodio['inicio']}"
            episodio["id"] = sha256(chave.encode()).hexdigest()[:16]
            episodios.append(episodio)
        componentes.append({"codigo": codigo, "nome": acumulado[0]["nome"], "episodios": len(acumulado),
                            "minutos": round(sum(e["minutos"] for e in acumulado), 2)})

    return {
        "periodos": sorted(cobertura, key=lambda p: p["inicio"]),
        "registros": len(fingerprints),
        "minutos": round(sum(e["minutos"] for e in episodios), 2),
        "componentes": sorted(componentes, key=lambda p: (-p["minutos"], p["codigo"])),
        "episodios": sorted(episodios, key=lambda e: (e["inicio"], e["codigo"])),
    }
