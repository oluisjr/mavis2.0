import { mapaCurvas, mapaOscilacoes, mapaTrajetoria, prepararTrajetoria } from "./charts.js";
import { $, api, count, element, feedback, fmt, showDate, tableRow } from "./ui.js";

const percentual = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });

function taxa(id, nome, medida) {
  const card = element("div", "validation-rate");
  let leitura = "Amostra indisponível";
  let intervalo = "";
  if (medida?.valor != null) {
    leitura = `${percentual.format(medida.valor)} · ${medida.casos}/${medida.total}`;
    intervalo = `IC95% ${medida.ic95.map(valor => percentual.format(valor)).join(" a ")}`;
  }
  card.id = id;
  card.append(element("p", null, nome), element("strong", null, leitura));
  if (intervalo) card.append(element("small", null, intervalo));
  return card;
}

function mostrarValidacao(dados) {
  const avaliada = dados.estado === "avaliado";
  $("validation-results").hidden = !avaliada;
  $("validation-badge").textContent = avaliada ? "Retrospectiva" : "Base insuficiente";
  if (!avaliada) {
    feedback("validation-feedback", dados.estado === "sem_registros"
      ? "A base ainda não contém um histórico de paradas para validação."
      : "Amostra insuficiente para separar calibração e teste.");
    return;
  }
  feedback("validation-feedback");
  $("validation-scope").textContent = `Corretivas elétricas · ${dados.linha} · horizonte de ${dados.horizonte_horas} h`;
  const sinal = dados.modelos.curvas;
  const base = dados.frequencia_base;
  $("validation-summary").textContent = `${sinal.antecipadas.casos} avisos úteis em ${base.casos} janelas com parada. Previsão operacional em validação.`;
  const indicadores = [
    ["Janelas reservadas", count(dados.teste)],
    ["Janelas com parada", count(base.casos)],
    ["Antecedência mediana", sinal.antecedencia_horas == null ? "—" : `${fmt(sinal.antecedencia_horas)} h`],
  ];
  $("validation-kpis").replaceChildren(...indicadores.map(([nome, valor]) => {
    const bloco = element("div", "validation-kpi");
    bloco.append(element("span", null, nome), element("strong", null, valor));
    return bloco;
  }));
  $("validation-rates").replaceChildren(
    taxa("rate-warn", "Com aviso por curva", sinal.com_aviso),
    taxa("rate-quiet", "Sem aviso por curva", sinal.sem_aviso),
  );
  $("validation-models").replaceChildren(...[["Curva completa", sinal], ["Média por solda", dados.modelos.media]]
    .filter(([, modelo]) => modelo)
    .map(([nome, modelo]) => tableRow(
      nome, `${modelo.antecipadas.casos}/${modelo.antecipadas.total}`,
      fmt(modelo.avisos_sem_registro_por_100), fmt(modelo.auc_roc), fmt(modelo.brier),
    )));
  $("validation-note").textContent = [
    `Teste a partir de ${showDate(dados.inicio_teste)}.`,
    `${dados.episodios} episódios no arquivo · ${dados.janelas_sem_historico} janelas sem histórico comparável no período.`,
    "Aviso útil tem ao menos 30 min de antecedência. Associação por horário à linha LZG1.",
    "Frequências retrospectivas com IC95% binomial.",
  ].join(" ");
}

function navegadorTem3D() {
  try {
    const contexto = document.createElement("canvas").getContext("webgl2");
    if (!contexto) return false;
    contexto.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function maiorPonto(valores) {
  return valores.reduce((maior, valor, i) => (
    valor != null && (maior === -1 || Math.abs(valor) > Math.abs(valores[maior])) ? i : maior
  ), -1);
}

export function criarDiagnostico(sensores, sessaoExpirada) {
  const grafico = $("curve-map");
  const oscilacao = $("oscillation-map");
  const caminho = $("trajectory-map");
  const select = $("map-sensor");
  const vista = $("map-view");
  const eixos = ["CORRENTE", "VELOCIDADE", "PRESSAO_SOLDA"].map(id => sensores.find(sensor => sensor.id === id)).filter(Boolean);
  for (const sensor of sensores) {
    if (eixos.length < 3 && !eixos.includes(sensor)) eixos.push(sensor);
  }
  const paineis = [
    { id: "managerial-map", mensagem: "map-feedback", grafico },
    { id: "managerial-oscillations", mensagem: "oscillation-feedback", grafico: oscilacao },
    { id: "managerial-trajectory", mensagem: "trajectory-feedback", grafico: caminho },
  ];
  const vistos = new Set();
  select.replaceChildren(...sensores.map(sensor => new Option(sensor.nome, sensor.id)));
  $("trajectory-scope").textContent = eixos.map(sensor => sensor.nome).join(" · ");
  let solda = null;
  let trajetoria = null;
  let consulta = null;
  let mapa = null;
  let validacao = null;
  let tem3D = null;
  let encerrado = false;
  let preferencia = vista.value;
  let revisao = 0;
  let fila = Promise.resolve();

  function tratar(error, id) {
    if (error.status === 401) sessaoExpirada();
    else feedback(id, error.message);
  }

  function chaveAtual() {
    return solda && `${solda.id}-${select.value}`;
  }

  function vistaDisponivel(relevo) {
    for (const opcao of vista.options) {
      opcao.disabled = (opcao.value.endsWith("3d") && !tem3D) ||
        (opcao.value.startsWith("desvios") && relevo === null);
    }
    const modo = relevo === null ? preferencia.replace("desvios", "") : preferencia;
    vista.value = tem3D ? modo : modo.replace("3d", "2d");
    return vista.value;
  }

  function descreverMapa(dados, sensor, modo) {
    if (modo.startsWith("desvios")) {
      const { relevo } = dados;
      const valores = relevo.curvas.at(-1).desvios;
      const pico = maiorPonto(valores);
      const diferenca = valores[pico];
      $("map-scope").textContent = `${relevo.curvas.length} soldas · mediana de ${relevo.referencias} anteriores`;
      $("map-note").textContent = `Azul abaixo, laranja acima. O maior desvio da solda #${dados.selecionada} foi de ${diferenca > 0 ? "+" : ""}${fmt(diferenca)} ${sensor.unidade} no ponto ${relevo.pontos[pico]}.`;
      grafico.setAttribute("aria-label", "Desvio da mediana histórica por solda e ponto");
      return;
    }
    $("map-scope").textContent = `${dados.curvas.length} soldas · receita e material comparáveis`;
    $("map-note").textContent = modo === "3d"
      ? `Pontos originais no eixo horizontal. A solda #${dados.selecionada} aparece em verde.`
      : `Pontos originais no eixo horizontal. A última linha é a solda #${dados.selecionada}.`;
    if (!dados.relevo) $("map-note").textContent += " Desvios requerem 12 curvas anteriores à janela exibida.";
    grafico.setAttribute("aria-label", "Curvas comparáveis em sequência");
  }

  async function renderizar(numero) {
    if (encerrado || numero !== revisao || !solda || !vistos.size) return;
    if (tem3D == null) tem3D = navegadorTem3D();
    const dados = mapa?.chave === chaveAtual() ? mapa.dados : null;
    const sensor = sensores.find(item => item.id === select.value);
    const modo = vistaDisponivel(dados?.relevo);
    const tridimensional = modo.endsWith("3d");
    const tarefas = [];
    if (dados?.curvas.length && vistos.has("managerial-map")) {
      tarefas.push([paineis[0], () => mapaCurvas(grafico, dados, sensor, modo), () => descreverMapa(dados, sensor, modo)]);
    }
    if (dados?.curvas.length && vistos.has("managerial-oscillations")) {
      const atual = dados.curvas.at(-1);
      const pico = maiorPonto(atual.oscilacoes);
      const temPontos = dados.curvas.some(curva => curva.oscilacoes.some(valor => valor != null));
      oscilacao.hidden = !temPontos;
      if (temPontos) {
        tarefas.push([paineis[1], () => mapaOscilacoes(oscilacao, dados, sensor, tridimensional), () => {
          $("oscillation-scope").textContent = `${dados.curvas.length} soldas · mediana móvel de 9 pontos`;
          $("oscillation-note").textContent = pico < 0 ? "A solda selecionada não tem oscilação mensurável."
            : `Maior oscilação local na solda selecionada de ${fmt(atual.oscilacoes[pico])} ${sensor.unidade} no ponto ${atual.pontos[pico]}.`;
        }]);
      } else {
        feedback("oscillation-feedback", "A mediana móvel requer ao menos três leituras válidas na janela.");
      }
    }
    if (vistos.has("managerial-trajectory")) {
      const serie = trajetoria;
      caminho.hidden = !serie;
      if (serie) {
        tarefas.push([paineis[2], () => mapaTrajetoria(caminho, serie, eixos, solda.id, tridimensional), () => {
          $("trajectory-note").textContent = [
            `${count(serie.solda.quantidade)} pontos com os três sensores.`,
            serie.historico ? "A linha pontilhada reúne as medianas históricas por ponto." : "",
            tridimensional ? "" : `A cor indica ${eixos[2].nome.toLocaleLowerCase("pt-BR")}.`,
          ].filter(Boolean).join(" ");
        }]);
      } else {
        feedback("trajectory-feedback", "A trajetória requer três sensores com leituras simultâneas em ao menos dois pontos.");
      }
    }
    for (const [painel, desenhar, descrever] of tarefas) {
      if (encerrado || numero !== revisao) return;
      painel.grafico.hidden = false;
      feedback(painel.mensagem);
      try {
        await desenhar();
        if (!encerrado && numero === revisao) descrever();
      } catch (error) {
        if (encerrado || numero !== revisao) return;
        if (tridimensional) {
          tem3D = false;
          Plotly.purge(painel.grafico);
          await renderizar(numero);
          return;
        }
        painel.grafico.hidden = true;
        tratar(error, painel.mensagem);
      }
    }
  }

  function redesenhar() {
    const numero = ++revisao;
    fila = fila.then(() => renderizar(numero)).catch(error => {
      if (!encerrado && numero === revisao) tratar(error, "map-feedback");
    });
  }

  async function carregarMapa() {
    if (encerrado || !solda || !(vistos.has("managerial-map") || vistos.has("managerial-oscillations"))) return;
    const chave = chaveAtual();
    if (mapa?.chave === chave) {
      redesenhar();
      return;
    }
    if (consulta?.chave === chave) return;
    consulta?.controller.abort();
    const controller = new AbortController();
    consulta = { chave, controller };
    for (const painel of paineis.slice(0, 2)) {
      painel.grafico.hidden = true;
      feedback(painel.mensagem, "Consultando curvas comparáveis…");
    }
    $("map-note").textContent = "";
    $("oscillation-note").textContent = "";
    try {
      const dados = await api(`soldas/${solda.id}/mapa?sensor=${select.value}`, { signal: controller.signal });
      if (controller.signal.aborted || encerrado || chave !== chaveAtual()) return;
      mapa = { chave, dados };
      redesenhar();
    } catch (error) {
      if (!controller.signal.aborted && !encerrado) {
        tratar(error, "map-feedback");
        if (error.status !== 401) tratar(error, "oscillation-feedback");
      }
    } finally {
      if (consulta?.controller === controller) consulta = null;
    }
  }

  async function carregarValidacao() {
    validacao = new AbortController();
    try {
      const dados = await api("validacao", { signal: validacao.signal });
      if (!validacao.signal.aborted && !encerrado) mostrarValidacao(dados);
    } catch (error) {
      if (!validacao.signal.aborted && !encerrado) tratar(error, "validation-feedback");
    }
  }

  const observer = new IntersectionObserver(entradas => {
    for (const entrada of entradas) {
      if (!entrada.isIntersecting) continue;
      observer.unobserve(entrada.target);
      if (entrada.target.id === "managerial-validation") carregarValidacao();
      else vistos.add(entrada.target.id);
    }
    carregarMapa();
    redesenhar();
  }, { rootMargin: "140px" });
  for (const painel of paineis) observer.observe($(painel.id));
  observer.observe($("managerial-validation"));
  select.addEventListener("change", () => {
    carregarMapa();
    redesenhar();
  });
  vista.addEventListener("change", () => {
    preferencia = vista.value;
    redesenhar();
  });
  return {
    atualizar(selecionada, indicadores) {
      if (solda?.id !== selecionada?.id) {
        consulta?.controller.abort();
        consulta = null;
        if (!selecionada) mapa = null;
      }
      solda = selecionada;
      trajetoria = prepararTrajetoria(eixos, indicadores);
      $("diagnostic-scope").textContent = solda ? `Solda #${solda.id}` : "Nenhuma curva no recorte.";
      $("diagnostic-controls").hidden = !solda;
      for (const painel of paineis) $(painel.id).hidden = !solda;
      $("trajectory-note").textContent = "";
      $("diagnostic-grid").hidden = false;
      carregarMapa();
      redesenhar();
    },
    dispose() {
      encerrado = true;
      observer.disconnect();
      consulta?.controller.abort();
      validacao?.abort();
      for (const painel of paineis) {
        if (painel.grafico.data) Plotly.purge(painel.grafico);
      }
    },
  };
}
