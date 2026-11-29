import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTarget, evaluateFromRecords } from '../src/target.mjs';
import { readInput } from '../input.mjs';

const base = {
  from: { east: true, west: false },
  to: { east: false, west: true },
  interlock: { maxOpen: 1, gatePair: ['east', 'west'] },
  flow: { limit: 1, pairs: [['east', 'west']] },
};

test('整组生效只看最终状态：交换两闸最终合法，可接受', () => {
  const r = evaluateTarget({ ...base, mode: 'group' });
  assert.equal(r.acceptable, true);
  assert.equal(r.gateMoves, 2);
  assert.equal(r.violations.length, 0);
});

test('逐项更新按先 west 后 east：中间状态两闸同开，预留流量双计不可接受', () => {
  const r = evaluateTarget({ ...base, mode: 'serial', order: ['west', 'east'] });
  assert.equal(r.acceptable, false);
  assert.ok(r.transientViolations.some((v) => v.code === 'FLOW_DOUBLE_COUNT'));
  assert.ok(r.transientViolations.some((v) => v.code === 'INTERLOCK_BREACH'));
  // 即使最终状态正确也不可接受。
  assert.equal(r.violations.length, 0);
});

test('逐项更新枚举顺序，先关 east 再开 west 的顺序安全', () => {
  const r = evaluateTarget({ ...base, mode: 'serial' });
  assert.deepEqual(r.safeOrders, [['east', 'west']]);
  assert.equal(r.acceptable, true);
  assert.equal(r.gateMoves, 1); // 本拍逐项只下发 1 个动作
  assert.equal(r.totalMoves, 2);
  assert.deepEqual(r.steps.map((s) => s.gate), ['east', 'west']);
  assert.ok(r.steps.every((s) => s.violations.length === 0));
});

test('最终状态本身违规时整组生效直接拒绝', () => {
  const r = evaluateTarget({
    from: { east: false, west: false },
    to: { east: true, west: true },
    interlock: base.interlock,
    flow: base.flow,
    mode: 'group',
  });
  assert.equal(r.acceptable, false);
  assert.ok(r.violations.some((v) => v.code === 'INTERLOCK_BREACH'));
});

test('与 fixtures 的 targets 记录一致：group 原子 2 动，serial 单步 1 动', async () => {
  const records = (await readInput()).records;
  const group = evaluateFromRecords(records, 'group');
  const serial = evaluateFromRecords(records, 'serial');
  assert.equal(group.gateMoves, records.targets.group.gateMoves);
  assert.equal(serial.gateMoves, records.targets.serial.gateMoves);
  assert.notEqual(group.mode, serial.mode);
});
