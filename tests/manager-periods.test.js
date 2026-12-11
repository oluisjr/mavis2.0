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

test('análise usa o período selecionado e até as 30 soldas mais recentes da receita', async () => {
  const {trendReadings, dateShift} = await import('../web/manager-analytics.js');
  const sensor = {id:'CORRENTE', nome:'Corrente', unidade:'kA'};
  const cat = {sensor_order:['CORRENTE'], scales:{CORRENTE:100}};
  const rows = Array.from({length:100}, (_, i) => ({weld_id:i+1, recipe_id:580,
    recorded_at:dateShift('2026-01-01',i)+'T12:00:00', points:3, material_in:i<2?3:7,
    material_out:i<2?1:7, measp:3, means:[i], thickness_in:1, thickness_out:1, width_in:1, width_out:1}));
  const result = days => trendReadings(rows, [dateShift('2026-04-10', -days+1), '2026-04-11'], cat, [sensor]).CORRENTE;
  assert.equal(result(7).total, 7); assert.equal(result(7).recentCount, 7); assert.equal(result(7).perWeld, null);
  assert.equal(result(30).total, 30); assert.deepEqual(result(30).ids, Array.from({length:30},(_,i)=>i+71));
  assert.equal(result(90).total, 90); assert.equal(result(90).recentCount,30); assert.equal(result(90).global.before,45);
  const all=trendReadings(rows,['2026-01-01','2026-04-11'],cat,[sensor]).CORRENTE;
  assert.equal(all.total,100);assert.equal(all.contexts,2);assert.equal(all.recentContexts,1);
  assert.equal(all.global.inicial,24.5);assert.equal(all.global.final,74.5);
  const empty=trendReadings(rows,['2025-01-01','2025-01-02'],cat,[sensor]).CORRENTE;
  assert.equal(empty.total,0);assert.equal(empty.global,null);
});

test('agrupamento mensal não incorpora soldas de fora do intervalo', async () => {
  let plot;globalThis.Plotly={react:async (_n,t,l)=>{plot={t,l};}};
  const node={removeAllListeners(){},on(){},setAttribute(){}};
  const rows=[point('2026-12-01',false),point('2026-12-15',true),point('2026-12-20',true)];
  rows[0].signals.CORRENTE.value=999;rows[1].signals.CORRENTE.value=10;rows[2].signals.CORRENTE.value=20;
  await drawHistory(node,rows,[{id:'CORRENTE',nome:'Corrente',unidade:'kA',cor:'#256ec4'}],null,['2026-12-10','2026-12-21'],'month',[],()=>{});
  assert.deepEqual(plot.t[2].y,[15]);assert.deepEqual(plot.t[2].x,['2026-12-10']);
  assert.deepEqual(plot.l.xaxis.range,['2026-12-10','2026-12-21']);delete globalThis.Plotly;
});

test('paradas são recortadas nos limites do período sem contar horas fora dele', async () => {
  const {periodStops}=await import('../web/manager-analytics.js');
  const stops=[{codigo:'080',nome:'solda',inicio:'2026-01-01T23:00:00',fim:'2026-01-02T02:00:00'},
    {codigo:'080',nome:'solda',inicio:'2026-01-03T10:00:00',fim:'2026-01-03T11:00:00'}];
  const x=periodStops(stops,['2026-01-02','2026-01-03']);
  assert.equal(x.episodes.length,1);assert.equal(x.minutes,120);assert.equal(x.groups[0].minutos,120);
});
