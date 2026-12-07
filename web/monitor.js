import { painelPeriodos } from "./charts.js";
import { criarDiagnostico } from "./diagnostico.js";
import { $, api, count, element, feedback, fmt, leitura, showTime } from "./ui.js";

const pct = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 2 });
const taxa = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 3 });
const listaNomes = new Intl.ListFormat("pt-BR", { type: "conjunction" });
// A primeira situação presente nesta ordem recebe o destaque no cabeçalho.
const triagens = {
  elevada: { titulo: "Planejar manutenção preventiva", orientacao: "Tendência elevada, hora de planejar uma manutenção preventiva." },
  pico: { titulo: "Verificar pico incomum", orientacao: "Pico incomum. Verifique a curva destacada." },
  perfil: { titulo: "Verificar a solda", orientacao: "Perfil deslocado. Verifique a solda." },
  atencao: { titulo: "Acompanhar as próximas soldas", orientacao: "Oscilação em observação. Acompanhe as próximas soldas." },
  insuficiente: { titulo: "Amostra insuficiente", orientacao: "Dados insuficientes para avaliar a tendência." },
  normal: { titulo: "Indicadores dentro do esperado", orientacao: "Tudo normal por aqui." },
};

function leituraGlobal(mudanca, sensor, receitasMistas) {
  if (receitasMistas) return ["Direção global disponível para uma receita"];
  if (!mudanca) return ["Amostra insuficiente na análise global"];
  if (mudanca.percentual == null) {
    if (mudanca.direcao === "estavel") return ["Oscilação estável na análise global"];
    return ["Variação de ", element("strong", null, leitura(mudanca.delta, sensor.unidade)), " na análise global"];
  }
  if (mudanca.direcao === "estavel") {
    return ["Oscilação estável na análise global (variação de ", element("strong", null, pct.format(mudanca.percentual / 100)), ")"];
  }
  const sentido = mudanca.direcao === "alta" ? "subida" : "queda";
  return ["Tendência de ", element("strong", null, `${sentido} de ${pct.format(Math.abs(mudanca.percentual) / 100)}`), " na análise global"];
}

function leituraPorSolda(mudanca, sensor) {
  if (!mudanca) return ["amostra insuficiente para a tendência por solda"];
  const valor = mudanca.por_solda;
  if (valor === 0) return ["variação de ", element("strong", null, "0%"), " a cada solda"];
  if (valor == null && mudanca.direcao === "estavel") return ["oscilação estável a cada solda"];
  const sentido = mudanca.delta_por_solda > 0 ? "subida" : "queda";
  const variacao = valor == null ? `de ${leitura(Math.abs(mudanca.delta_por_solda), sensor.unidade)}`
    : Math.abs(valor) < .0005 ? "inferior a 0,001%" : `de ${taxa.format(Math.abs(valor) / 100)}`;
  return [element("strong", null, `${sentido} média ${variacao}`), " a cada solda"];
}

function descreverTriagem(triagem, sensor) {
  const { estado, pico, limite_pico, trecho, motivos } = triagem;
  if (estado === "perfil") return `${count(trecho)} pontos consecutivos fora da faixa`;
  if (estado === "pico") return `Pico local de ${leitura(pico, sensor.unidade)} ante referência de ${leitura(limite_pico, sensor.unidade)}`;
  return motivos.join(" e ");
}

function mostrarPrioridade(painel, sensores) {
  const box = $("monitor-priority");
  box.hidden = !painel.soldas;
  if (box.hidden) return;

  const indicadores = sensores.map(sensor => ({ sensor, triagem: painel.indicadores[sensor.id].triagem }));
  const estado = Object.keys(triagens).find(chave => indicadores.some(item => item.triagem.estado === chave));
  const grupo = indicadores.filter(item => item.triagem.estado === estado);
  const { sensor, triagem } = grupo[0];
  const nomes = listaNomes.format(grupo.map(item => item.sensor.nome));
  const evidencia = grupo.length === 1 ? descreverTriagem(triagem, sensor) : "";

  box.dataset.estado = estado;
  $("priority-label").textContent = estado === "normal" || estado === "insuficiente" ? "Triagem do recorte" : "Prioridade no recorte";
  $("priority-action").textContent = triagens[estado].titulo;
  $("priority-evidence").textContent = estado === "normal"
    ? `${count(grupo.length)} ${grupo.length === 1 ? "indicador avaliado" : "indicadores avaliados"}`
    : [nomes, evidencia].filter(Boolean).join(" · ");
}

function mostrarLegenda(disponivel) {
  const legenda = $("monitor-criterion");
  if (!disponivel) {
    legenda.textContent = "Histórico de picos disponível após reimportar a base.";
    return;
  }
  legenda.replaceChildren(
    element("span", "criterion-line", "Oscilação P90 (esq.)"),
    element("span", "criterion-peak", "Maior pico (dir.)"),
  );
}

function dado(label, valor) {
  const node = element("span", "indicator-fact");
  node.append(`${label} `, element("strong", null, valor));
  return node;
}

function cartao(sensor) {
  const card = element("section", "card monitor-indicator");
  const header = element("header", "indicator-head");
  const title = element("h3", "indicator-title");
  title.append(sensor.nome, element("small", null, sensor.unidade));
  title.id = `indicador-${sensor.id}`;
  card.style.setProperty("--sensor-color", sensor.cor);
  card.setAttribute("aria-labelledby", title.id);
  const evidencia = element("div", "indicator-evidence");
  header.append(title, evidencia);
  const grafico = element("div", "indicator-charts");
  grafico.setAttribute("role", "region");
  grafico.setAttribute("aria-label", `${sensor.nome} por solda, diário, mensal e anual`);
  const legenda = element("div", "indicator-reading");
  const texto = element("p", "indicator-text");
  const status = element("p", "indicator-status");
  legenda.append(texto, status);
  card.append(header, grafico, legenda);
  return { card, grafico, evidencia, texto, status, ouvindo: false };
}

export function criarMonitor(lista, sessaoExpirada, abrirRegistro) {
  const sensores = [...lista].sort((a, b) => Number(b.id === "CORRENTE") - Number(a.id === "CORRENTE"));
  const slots = new Map(sensores.map(sensor => [sensor.id, cartao(sensor)]));
  const area = $("monitor-indicators");
  const picker = $("monitor-weld");
  const diagnostico = criarDiagnostico(sensores, sessaoExpirada);
  area.append(...[...slots.values()].map(slot => slot.card));
  area.hidden = true;
  const compacto = matchMedia("(max-width: 840px)");
  let painel = null;
  let chave = "";
  let request = null;
  let filtrosAtuais = new URLSearchParams();

  async function desenhar() {
    if (!painel?.soldas) return;
    const colunas = compacto.matches ? 2 : 4;
    // Calcula as caixas dos gráficos após tornar visíveis as seções.
    area.hidden = false;
    await Promise.all(sensores.map(async (sensor) => {
      const slot = slots.get(sensor.id);
      const resultado = painel.indicadores[sensor.id];
      const global = leituraGlobal(resultado.global, sensor, painel.receitas_mistas);
      slot.texto.replaceChildren(...global, " e ", ...leituraPorSolda(resultado.por_solda, sensor), ".");
      const { estado, motivos, pico } = resultado.triagem;
      const n = resultado.graficos.solda.length;
      const comparaveis = resultado.comparaveis;
      const ic = resultado.global?.ic_delta;
      let suporte = element("span", "indicator-fact", "Sem curva no recorte");
      if (comparaveis) {
        const unidade = comparaveis === n ? "pontos" : "pontos comparados";
        suporte = dado("Fora da faixa", `${count(resultado.fora)} de ${count(comparaveis)} ${unidade}`);
      } else if (n) {
        suporte.textContent = `${count(n)} pontos · Faixa histórica insuficiente`;
      }
      const fatos = [suporte];
      if (pico != null) fatos.push(dado("Pico local", leitura(pico, sensor.unidade)));
      if (ic) fatos.push(dado("IC95% global", `${ic.map(fmt).join(" a ")} ${sensor.unidade}`));
      slot.evidencia.replaceChildren(...fatos);
      if (estado === "pico" || estado === "perfil") {
        slot.texto.append(` ${descreverTriagem(resultado.triagem, sensor)}.`);
      }
      slot.texto.title = [
        "Variação dos picos locais, pelos primeiros e últimos dias válidos e pela sequência de soldas comparáveis.",
        ic ? "Intervalo por reamostragem em blocos." : "",
      ].filter(Boolean).join(" ");
      slot.card.dataset.estado = estado;
      slot.status.textContent = triagens[estado].orientacao;
      slot.status.title = motivos.length ? motivos.join(" · ") : "Triagem da oscilação e dos picos locais neste recorte.";
      await painelPeriodos(slot.grafico, resultado.graficos, sensor, `${chave}-${colunas}`, colunas);
      if (!slot.ouvindo) {
        slot.grafico.on("plotly_click", evento => {
          const ponto = evento.points[0];
          if (ponto?.data.meta === "pico" && ponto.customdata) abrirRegistro(`/soldas/${ponto.customdata}`);
        });
        slot.ouvindo = true;
      }
    }));
  }

  async function atualizar(filtros, solda = "") {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    $("monitor-priority").setAttribute("aria-busy", "true");
    area.setAttribute("aria-busy", "true");
    feedback("feedback");
    try {
      filtrosAtuais = new URLSearchParams(filtros);
      const query = new URLSearchParams(filtrosAtuais);
      if (solda) query.set("solda", solda);
      const resultado = await api(`painel/tendencias?${query}`, { signal });
      if (signal.aborted) return;
      painel = resultado;
      chave = String(query);
      $("page-subtitle").textContent = painel.soldas
        ? `${count(painel.soldas)} soldas no recorte · ${count(painel.com_curva)} com curva completa`
        : "Nenhuma solda neste recorte.";
      mostrarPrioridade(painel, sensores);
      $("monitor-summary").hidden = !painel.soldas;
      mostrarLegenda(painel.picos_disponiveis);
      $("monitor-pick").hidden = !painel.selecionada;
      if (painel.selecionada) {
        $("monitor-comparaveis").textContent = `${count(painel.comparaveis)} na sequência comparável`;
        picker.replaceChildren(...painel.opcoes.map(row =>
          new Option(`#${row.id} · ${showTime(row.datahora)}`, row.id)));
        picker.value = painel.selecionada.id;
        $("monitor-detail-link").href = `/soldas/${painel.selecionada.id}`;
      }
      area.hidden = !painel.soldas;
      await desenhar();
      if (!signal.aborted) diagnostico.atualizar(painel.selecionada, painel.indicadores);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) return sessaoExpirada();
      $("page-subtitle").textContent = "";
      $("monitor-priority").hidden = true;
      $("monitor-summary").hidden = true;
      $("diagnostic-grid").hidden = true;
      area.hidden = true;
      feedback("feedback", error.message);
    } finally {
      if (!signal.aborted) {
        $("monitor-priority").setAttribute("aria-busy", "false");
        area.setAttribute("aria-busy", "false");
      }
    }
  }

  const ajustar = () => desenhar().catch(error => feedback("feedback", error.message));
  compacto.addEventListener("change", ajustar);
  picker.addEventListener("change", () => atualizar(filtrosAtuais, picker.value));
  return {
    atualizar,
    dispose() {
      request?.abort();
      compacto.removeEventListener("change", ajustar);
      diagnostico.dispose();
      for (const { grafico } of slots.values()) {
        if (grafico.data) Plotly.purge(grafico);
      }
    },
  };
}
