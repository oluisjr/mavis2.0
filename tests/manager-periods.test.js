import test from 'node:test';
import assert from 'node:assert/strict';
import { periodSummary } from '../web/manager-analytics.js';
import { drawHistory } from '../web/manager-history.js';

const point = (date, outside, points = 3) => ({
  row: {recorded_at:`${date}T12:00:00`, weld_id: Number(date.slice(-2)), points},
  signals: {CORRENTE: {value:10, low:9, high:11, outside}},
});
test('resumo conta somente soldas no intervalo e distingue ausência de avaliação', () => {
  const rows = [point('2026-12-01', false), point('2026-12-02', true), point('2026-12-03', null, 0), point('2026-12-04', true)];
  assert.deepEqual(periodSummary(rows, '2026-12-02', '2026-12-04'), {total:2, withCurve:1, evaluated:1, outside:1});
  assert.deepEqual(periodSummary(rows, '2026-12-03', '2026-12-04'), {total:1, withCurve:0, evaluated:0, outside:0});
  assert.deepEqual(periodSummary(rows, '2026-12-05', '2026-12-06'), {total:0, withCurve:0, evaluated:0, outside:0});
});
test('histórico mantém todos os pontos e dispensa a cópia pesada do rangeslider Plotly', async () => {
  let plot;
  globalThis.Plotly = {react: async (_node, traces, layout) => { plot = {traces, layout}; }};
  const node = {removeAllListeners(){}, on(){}, setAttribute(){}};
  const rows = [point('2026-12-01', false), point('2026-12-02', true)];
  const sensor = {id:'CORRENTE', nome:'Corrente', unidade:'kA', cor:'#256ec4'};
  await drawHistory(node, rows, [sensor], '2026-12-02', ['2026-12-01', '2026-12-03'], 'weld', [], () => {});
  assert.equal(plot.layout.xaxis.rangeslider, undefined);
  assert.equal(plot.traces[2].y.length, 2);
  assert.match(plot.traces[2].hovertemplate, /kA/);
  delete globalThis.Plotly;
});
