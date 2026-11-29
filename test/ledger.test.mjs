import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from '../src/ledger.mjs';
import { readInput } from '../input.mjs';

async function buildLedger() {
  const records = (await readInput()).records;
  const gates = [...new Set(records.records.map((r) => r.gate))].sort();
  const ledger = new Ledger({
    gates,
    confirmedBefore: records.confirmedBefore,
    interlock: records.interlock,
    flow: records.flow,
  });
  ledger.ingest(records.records);
  return { records, ledger, gates };
}

test('台账区分打算发的动作、确证转换与无法定位水量的区间', async () => {
  const { records, ledger, gates } = await buildLedger();
  ledger.dispatch(5, gates.map((g) => ({ gate: g, value: records.plan.to[g] })));
  const report = ledger.replay(6);

  // 意图：两闸都打算动作。
  assert.deepEqual(report.intents.map((i) => i.gate).sort(), ['east', 'west']);
  // 推演到拍 6：west 拍 5 同值确证、east 拍 6 同值确证，两条意图最终都 confirmed。
  assert.ok(report.intents.every((i) => i.status === 'confirmed'));
  // 但在拍 5 当下，east 只有 ack 尚未确证。
  const atFive = ledger.replay(5);
  const eastAtFive = atFive.intents.find((i) => i.gate === 'east');
  assert.equal(eastAtFive.status, 'acked');

  // 确证转换：west tick5 开、east tick6 关。
  assert.deepEqual(report.transitions.map((t) => `${t.tick}:${t.gate}:${t.to}`), [
    '5:west:true',
    '6:east:false',
  ]);

  // east 在拍 5 只有 ack，拍 6 才 confirmed，区间内水量无法定位。
  const gap = report.unlocatableIntervals.find((i) => i.gate === 'east');
  assert.ok(gap);
  assert.equal(gap.fromTick, 5);
  assert.equal(gap.toTick, 6);
});

test('ack 已到未确证归 device 等待，无任何证据归 readback 等待', async () => {
  const { records, ledger } = await buildLedger();
  // 只下发 east 的意图：它在拍 5 有 ack、拍 6 才有 confirmed，推演到拍 5 时属设备等待。
  ledger.dispatch(5, [{ gate: 'east', value: records.plan.to.east }]);
  const atFive = ledger.replay(5);
  assert.equal(atFive.waits.length, 1);
  assert.equal(atFive.waits[0].gate, 'east');
  assert.equal(atFive.waits[0].kind, 'device');
  // 推演推进到拍 6，同值 confirmed 到达后等待解除。
  assert.equal(ledger.replay(6).waits.length, 0);

  // 另一个无任何证据的闸：readback 等待。
  const bare = new Ledger({ gates: ['east', 'west'], confirmedBefore: { tick: 4, east: true, west: false } });
  bare.dispatch(5, [{ gate: 'west', value: true }]);
  const waits = bare.replay(5).waits;
  assert.equal(waits[0].kind, 'readback');
});

test('值班员按实际状态重发下一拍：仅对仍与期望不符的闸生成命令', async () => {
  const { records, ledger } = await buildLedger();
  ledger.ingest(records.records);
  ledger.replay(6);
  const commands = ledger.planNextTick(records.plan.to);
  // tick6 后 east=false 已确证，west=true 已确证，均与计划一致，无需重发。
  assert.deepEqual(commands, []);

  const commands2 = new Ledger({
    gates: ['east', 'west'],
    confirmedBefore: { tick: 4, east: true, west: false },
  }).planNextTick({ east: false, west: true });
  assert.deepEqual(commands2.map((c) => c.gate).sort(), ['east', 'west']);
});

test('没有 confirmed 覆盖的闸区间标记 NO_CONFIRMATION', () => {
  const ledger = new Ledger({ gates: ['east'], confirmedBefore: { tick: 0, east: false } });
  ledger.ingest([{ tick: 1, gate: 'east', ack: 'received' }]);
  ledger.dispatch(1, [{ gate: 'east', value: true }]);
  const report = ledger.replay(3);
  const gap = report.unlocatableIntervals.find((i) => i.reason === 'NO_CONFIRMATION');
  assert.ok(gap);
  assert.equal(report.waits[0].kind, 'device');
});
