/** Adapter for the exported, immutable GitHub Pages evaluation scenarios. */
const cache = new Map();
async function read(path, signal) {
  if (cache.has(path)) return cache.get(path);
  const response = await fetch(new URL(`data/${path}`, document.baseURI), {
    signal,
  });
  if (!response.ok)
    throw new Error(
      "Cenário não disponível nesta publicação. Escolha uma das soldas da amostra.",
    );
  const data = await response.json();
  cache.set(path, data);
  return data;
}
export async function staticApi(path, options = {}) {
  if (options.method && options.method !== "GET")
    throw new Error(
      "A publicação do Pages contém cenários de avaliação somente para consulta.",
    );
  if (path === "sessao") return { autorizado: true, senha_configurada: false };
  if (path === "catalogo") return read("catalogo.json", options.signal);
  if (path === "manutencao") return read("manutencao.json", options.signal);
  const request = new URL(path, "https://mavis.invalid/");
  if (request.pathname === "/painel/executivo") {
    const catalog = await read("catalogo.json", options.signal);
    const recipe = catalog.receitas.find(
      (r) => String(r.id) === request.searchParams.get("receita"),
    );
    if (!recipe) throw new Error("Selecione uma receita da publicação.");
    const weld = request.searchParams.get("solda") || String(recipe.padrao);
    if (!recipe.amostras.some((w) => String(w.id) === weld))
      throw new Error(
        "Esta solda não integra os cenários publicados. Selecione uma das amostras da receita.",
      );
    return read(`painel-${weld}.json`, options.signal);
  }
  const map = request.pathname.match(/^\/soldas\/(\d+)\/mapa$/);
  if (map) {
    const sensor = request.searchParams.get("sensor");
    if (
      ![
        "CORRENTE",
        "VELOCIDADE",
        "PRESSAO_SOLDA",
        "PRESSAO_MARTELADOR",
      ].includes(sensor)
    )
      throw new Error("Sensor inválido.");
    return read(`mapa-${map[1]}-${sensor}.json`, options.signal);
  }
  throw new Error(
    "Esta consulta está disponível na aplicação Python completa.",
  );
}
