import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/compiler.mjs';
import { Interpreter } from '../src/interpreter.mjs';

const SOURCE = `plant wetland
signal stop = inlet_loss
signal east = not stop and not west when gate_in
signal west = not stop and not east when gate_in
signal pool = previous(east, false)
branch south = request_south and not stop
`;

function interp() {
  return new Interpreter(compile(SOURCE));
}

test('上游停供时互斥环由停供信号得到唯一结果', () => {
  const r = interp().step({ inlet_loss: true, gate_in: true, request_south: false });
  assert.equal(r.values.stop, true);
  assert.equal(r.values.east, false);
  assert.equal(r.values.west, false);
  assert.equal(r.waits.length, 0);
});

test('守卫开启且上游可用时环有两个不动点，进入语义等待；独立分配支路照常求值', () => {
  const r = interp().step({ inlet_loss: false, gate_in: true, request_south: true });
  assert.equal(r.values.east, null);
  assert.equal(r.values.west, null);
  assert.equal(r.waits.length, 1);
  assert.equal(r.waits[0].kind, 'semantic');
  assert.equal(r.waits[0].code, 'CYCLE_AMBIGUOUS');
  assert.deepEqual(r.waits[0].names.sort(), ['east', 'west']);
  // south 支路与环完全独立，不能被连带停掉。
  assert.equal(r.values.south, true);
  assert.deepEqual(r.branchActions, ['south']);
});

test('一处环等待不影响完全独立的支路', () => {
  const src = `signal a = not a
signal solo = not external_x
`;
  const r = new Interpreter(compile(src)).step({ external_x: false });
  assert.equal(r.values.a, null);
  assert.equal(r.values.solo, true);
  assert.deepEqual(r.waits[0].names, ['a']);
});

test('previous 第一拍读声明初值，之后读上一拍确证值', () => {
  const machine = interp();
  const first = machine.step({ inlet_loss: true, gate_in: true, request_south: false });
  assert.equal(first.values.pool, false); // previous(east, false)
  const second = machine.step({ inlet_loss: false, gate_in: false, request_south: false });
  assert.equal(second.values.pool, false); // 上一拍 east=false
});

test('守卫关闭时保持上一拍确证值', () => {
  const machine = interp();
  // 第一拍停供：east/west 唯一为 false。
  machine.step({ inlet_loss: true, gate_in: true, request_south: false });
  // 第二拍守卫关闭（gate_in=false），保持 false，不产生等待。
  const r = machine.step({ inlet_loss: false, gate_in: false, request_south: false });
  assert.equal(r.values.east, false);
  assert.equal(r.values.west, false);
  assert.equal(r.waits.length, 0);
});

test('外部读回缺失记为 readback 等待，而不是语义等待', () => {
  const r = interp().step({});
  assert.equal(r.values.stop, null);
  assert.ok(r.waits.some((w) => w.kind === 'readback' && w.code === 'EXTERNAL_INPUT_MISSING'));
});

test('无初值的环内延迟信号首拍报读回等待', () => {
  // x 仅依赖 previous(y)，与 y 不构成同拍环；首拍缺延迟证据时等待读回。
  const plan = compile('signal x = previous(y)\nsignal y = not x\n');
  assert.equal(plan.sccs.filter((s) => s.cyclic).length, 0);
  const r = new Interpreter(plan).step({});
  assert.ok(r.waits.some((w) => w.kind === 'readback' && w.code === 'DELAY_NO_INITIAL'));
});

test('守卫开启的多解环在有历史后可由保持值唯一裁定', () => {
  // 环外信号用 previous 给两个成员都声明初值，守卫关闭的首拍把初值保持为历史。
  const plan = compile(`signal east = not west when gate_in
signal west = not east when gate_in
signal h1 = previous(east, true)
signal h2 = previous(west, false)
`);
  const machine = new Interpreter(plan);
  const first = machine.step({ gate_in: false });
  assert.equal(first.values.east, true);
  assert.equal(first.values.west, false);
  // 第二拍守卫开启，两个不动点中与历史一致的 (east=true, west=false) 被唯一裁定。
  const r = machine.step({ gate_in: true });
  assert.equal(r.values.east, true);
  assert.equal(r.values.west, false);
  assert.equal(r.waits.length, 0);
});

test('非环延迟信号无初值时记读回等待', () => {
  const plan = compile('signal x = previous(feed)\n');
  const r = new Interpreter(plan).step({});
  assert.ok(r.waits.some((w) => w.kind === 'readback' && w.code === 'DELAY_NO_INITIAL'));
});

test('矛盾环报语义等待并给出矛盾代码', () => {
  const r = new Interpreter(compile('signal a = not a\n')).step({});
  assert.equal(r.values.a, null);
  assert.equal(r.waits[0].code, 'CYCLE_NO_FIXED_POINT');
});
