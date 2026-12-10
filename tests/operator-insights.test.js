import test from "node:test";
import assert from "node:assert/strict";
import {
  componentHealth,
  equipmentHealth,
  simpleChange,
  toneForScore,
} from "../web/operator-insights.js";
const sensor = { id: "CORRENTE", nome: "Corrente", unidade: "kA" };
const normal = () => ({
  media: 10,
  referencias: 30,
  comparaveis: 100,
  fora: 10,
  graficos: { solda: Array.from({ length: 100 }, () => ({ valor: 10 })) },
  triagem: { pico: 1, limite_pico: 2, trecho: 2 },
  tendencia_media: { delta: 0, percentual: 0, ic95: [0, 0] },
  por_solda: null,
});
test("missing evidence has no health score and never appears green", () => {
  const item = normal();
  item.referencias = 5;
  const result = componentHealth(item, sensor);
  assert.equal(result.score, null);
  assert.equal(result.tone, "unknown");
  assert.equal(toneForScore(NaN).tone, "unknown");
  const invalid = normal();
  invalid.fora = NaN;
  assert.equal(componentHealth(invalid, sensor).score, null);
  delete invalid.referencias;
  assert.equal(componentHealth(invalid, sensor).tone, "unknown");
});
test("condition score worsens as measured deviations increase", () => {
  const base = normal();
  const mild = normal();
  mild.fora = 40;
  const severe = normal();
  severe.fora = 90;
  severe.triagem.trecho = 80;
  const scores = [base, mild, severe].map((i) => componentHealth(i, sensor));
  assert.ok(
    scores[0].score > scores[1].score && scores[1].score > scores[2].score,
  );
  assert.equal(scores[0].tone, "good");
  assert.equal(scores[2].tone, "critical");
  assert.equal(scores[2].label, "Verificar agora");
});
test("overall condition uses the worst observed component and exposes partial coverage", () => {
  const a = normal(),
    b = normal();
  b.triagem.pico = 4;
  const sensors = [
    sensor,
    { id: "VELOCIDADE", nome: "Velocidade", unidade: "m/min" },
    { id: "PRESSAO_SOLDA", nome: "Pressão", unidade: "kN" },
  ];
  const r = equipmentHealth(
    { indicadores: { CORRENTE: a, VELOCIDADE: b } },
    sensors,
  );
  assert.equal(r.score, componentHealth(b, sensors[1]).score);
  assert.equal(r.worst.sensor, "VELOCIDADE");
  assert.equal(r.partial, true);
  assert.equal(r.available, 2);
  const incomplete = equipmentHealth(
    { indicadores: { CORRENTE: normal() } },
    sensors,
  );
  assert.equal(incomplete.score, null);
  assert.equal(incomplete.tone, "unknown");
});
test("unconfirmed changes remain uncertain in operator language", () => {
  const phrase = simpleChange(
    { delta: 1, percentual: 10, ic95: [-1, 2] },
    "kA",
  );
  assert.match(phrase, /10%/);
  assert.match(phrase, /precisa ser confirmada/);
  assert.doesNotMatch(phrase, /delta|bootstrap|inconclusiva|falhar/);
  assert.match(
    simpleChange({ delta: -1, percentual: -10, ic95: [-2, -0.5] }, "kA"),
    /caiu 10%/,
  );
});
