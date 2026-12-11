import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import {
  decodeCurve,
  comparable,
  periodHistory,
  recipeOverview,
  recipePattern,
  buildForecast,
} from "../web/supabase-analytics.js";
import { historicalSignals, historyPeriods } from "../web/manager-analytics.js";
const catalog = {
  sensor_order: ["CORRENTE"],
  scales: { CORRENTE: 10 },
  sensores: [{ id: "CORRENTE", nome: "Corrente", unidade: "kA" }],
};
const row = (id, value = 100, extra = {}) => ({
  weld_id: id,
  recipe_id: 123,
  recorded_at: new Date(Date.UTC(2025, 0, 1, 0, id)).toISOString().slice(0, 19),
  points: 3,
  material_in: 2,
  material_out: 3,
  measp: 3,
  thickness_in: 1,
  thickness_out: 1,
  width_in: 1000,
  width_out: 1000,
  means: [value / 10],
  features: [[0, value / 10, value / 10]],
  ...extra,
});
test("lossless curve round trip and engineering scale", async () => {
  const raw = [1, 2, 3, 100, 120, 63806],
    buffer = Buffer.alloc(48);
  raw.forEach((v, i) => buffer.writeDoubleLE(v, i * 8));
  const decoded = await decodeCurve(
    {
      encoding: "mavis-f64-zlib-v1",
      payload: deflateSync(buffer).toString("base64"),
    },
    catalog,
  );
  assert.deepEqual(decoded, { points: [1, 2, 3], CORRENTE: [10, 12, 6380.6] });
  await assert.rejects(() => decodeCurve({ encoding: "unknown" }, catalog));
});
test("reference excludes future, different materials and same timestamp", () => {
  const target = row(50),
    rows = [row(1), row(49, 100, { material_in: 4 }), row(50), row(51)];
  assert.deepEqual(
    comparable(rows, target).map((r) => r.weld_id),
    [1],
  );
});
test("manager and weld curves prefer matching dimensions with enough history", () => {
  const same = Array.from({ length: 30 }, (_, i) => row(i + 1));
  const wider = row(31, 300, { width_in: 1500 });
  const target = row(32, 110, { recorded_at: "2025-01-03T10:00:00" });
  const rows = [...same, wider, target];
  assert.deepEqual(comparable(rows, target), same);
  assert.equal(comparable(rows.slice(1), target).length, 30);
  const samples = historicalSignals(rows, catalog.sensor_order, catalog.sensores);
  const last = samples.at(-1).signals.CORRENTE;
  assert.deepEqual(last, { value: 11, low: 10, high: 10, outside: true });
  const days = historyPeriods(samples, "day", catalog.sensores);
  assert.equal(days[1].date, "2025-01-02");
  assert.equal(days[1].signals.CORRENTE.value, null);
  assert.equal(days[2].signals.CORRENTE.value, 11);
});
test("calendar retains missing days and does not create zero measurements", () => {
  const result = periodHistory(
    [
      row(1, 100, { recorded_at: "2025-01-01T10:00:00" }),
      row(2, 120, { recorded_at: "2025-01-03T10:00:00" }),
    ],
    "CORRENTE",
    catalog,
    "dia",
  );
  assert.equal(result.length, 3);
  assert.equal(result[1].p90, null);
  assert.equal(result[1].validas, 0);
  assert.equal(result[2].pico, 12);
});
test("recipe control freezes baseline, stratifies dimensions and excludes later welds", () => {
  const rows = Array.from({ length: 100 }, (_, i) =>
    row(i, i < 70 ? 100 : 120),
  );
  rows.push(row(101, 999), row(2, 999, { width_in: 2000 }));
  const report = recipeOverview(rows, row(99), catalog),
    s = report.sensors[0];
  assert.equal(report.contexts, 100);
  assert.equal(s.initial, 10);
  assert.equal(s.final, 12);
  assert.equal(s.pct, 20);
  assert.equal(s.outside, 30);
  assert.equal(s.ewmaAlert, true);
  assert.equal(s.cusumAlert, true);
  assert.match(s.text, /subiu 20.0%/);
  assert.deepEqual(s.ci, [2, 2]);
  const stable = recipeOverview(
    Array.from({ length: 100 }, (_, i) => row(i)),
    row(99),
    catalog,
  ).sensors[0];
  assert.equal(stable.outside, 0);
  assert.equal(stable.ewmaAlert, false);
  assert.equal(stable.cusumAlert, false);
});
test("recipe pattern uses earlier matching welds and keeps the first 30 fixed", () => {
  const initial = Array.from({ length: 30 }, (_, i) => row(i + 1));
  const target = row(50, 115);
  const extras = [
    row(31, 800, { recipe_id: 999 }),
    row(32, 800, { points: 0 }),
    row(33, 800, { width_in: 2000 }),
    row(34, 800, { material_in: 4 }),
    row(35, 800, { measp: 4 }),
    row(36, 170),
    row(49, 800, { recorded_at: target.recorded_at }),
    row(51, 800),
  ];
  const [result] = recipePattern([...extras, target, ...initial], 123, target.recorded_at, target, catalog);
  assert.deepEqual(result.context, { low: 10, center: 10, high: 10, start: initial[0].recorded_at,
    end: initial[29].recorded_at, n: 30 });
  assert.equal(result.general.n, 34);
  assert.equal(result.direction, "above");
  assert.equal(result.value, 11.5);
  const [mismatch] = recipePattern([...initial, extras[2]], 123, target.recorded_at, { ...target, width_in: 2000 }, catalog);
  assert.equal(mismatch.comparableCount, 1);
  assert.equal(mismatch.context, null);
  assert.equal(mismatch.direction, null);
  assert.equal(mismatch.general.n, 31);
});
test("prediction refuses a calibration origin and insufficient windows", () => {
  const validation = {
    inicio_teste: "2025-02-01",
    modelos: { curvas: { calibracao_com_aviso: { casos: 1, total: 10 } } },
  };
  assert.equal(
    buildForecast(validation, "2025-01-01T00:00:00", []).estado,
    "sem_modelo",
  );
  assert.equal(
    buildForecast(validation, "2025-02-02T00:00:00", []).estado,
    "insuficiente",
  );
});
