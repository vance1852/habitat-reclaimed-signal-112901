import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/compiler.mjs';
import { ParseError } from '../src/parser.mjs';
import { LexError } from '../src/lexer.mjs';

const SOURCE = `plant wetland
signal stop = inlet_loss
signal east = not stop and not west when gate_in
signal west = not stop and not east when gate_in
signal pool = previous(east, false)
branch south = request_south and not stop
`;

test('编译产物包含外部输入、初值与 SCC 结构', () => {
  const plan = compile(SOURCE);
  assert.equal(plan.plant, 'wetland');
  assert.deepEqual(plan.externals.sort(), ['gate_in', 'inlet_loss', 'request_south']);
  assert.equal(plan.initials.east, false);
  const cyclic = plan.sccs.filter((s) => s.cyclic);
  assert.equal(cyclic.length, 1);
  assert.deepEqual(cyclic[0].members, ['east', 'west']);
});

test('环诊断区分停供唯一解与守卫开启时的多解，并列出外部条件/源引用/初值', () => {
  const plan = compile(SOURCE);
  const diag = plan.diagnostics.find((d) => d.scc !== undefined);
  assert.ok(diag);
  assert.equal(diag.severity, 'warning');

  const ambiguous = diag.table.find((r) =>
    r.condition.stop === false && r.condition.gate_in === true);
  assert.equal(ambiguous.status, 'ambiguous');
  assert.ok(ambiguous.candidates.length >= 2);

  const stopped = diag.table.find((r) =>
    r.condition.inlet_loss === undefined && r.condition.stop === true);
  assert.equal(stopped.status, 'fixed');

  // gate_in / inlet_loss 是外部条件；inlet_loss 经 stop 间接进入环条件，
  // 故诊断外部名里至少有 gate_in，源引用里有 stop，条件行按上游值 stop 展开。
  assert.ok(diag.externals.includes('gate_in'));
  assert.deepEqual(diag.sources, ['stop']);
  assert.deepEqual(diag.initials.map((d) => d.name).sort(), ['east']);
});

test('守卫关闭时结果由保持值确定，缺少初值被列入诊断', () => {
  const plan = compile(SOURCE);
  const diag = plan.diagnostics.find((d) => d.scc !== undefined);
  assert.deepEqual(diag.missingInitials.sort(), ['west']);
  const held = diag.table.find((r) => r.condition.gate_in === false);
  assert.ok(['held', 'fixed'].includes(held.status));
});

test('带初值的反馈环：编译期仍标出守卫开启的多解，初值被登记，未声明初值的成员被点名', () => {
  const src = `signal a = not b when enable
signal b = not a when enable
signal seed = previous(a, true)
`;
  const plan = compile(src);
  const diag = plan.diagnostics.find((d) => d.scc !== undefined);
  assert.equal(diag.code, 'CYCLE_AMBIGUOUS');
  // b 没有 previous 初值，守卫关闭首拍无法保持；a 已声明。
  assert.deepEqual(diag.missingInitials, ['b']);
  assert.ok(diag.initials.some((d) => d.name === 'a' && d.init === true));
  // 守卫关闭（enable=false）的行全部可由保持值确定。
  assert.ok(diag.table.filter((r) => r.condition.enable === false)
    .every((r) => r.status === 'held' || r.status === 'fixed'));
});

test('矛盾环报 error，独立支路不被连带', () => {
  const src = `signal a = not a
signal solo = not external_x
`;
  const plan = compile(src);
  const diag = plan.diagnostics.find((d) => d.code === 'CYCLE_CONTRADICTION');
  assert.equal(diag.severity, 'error');
  assert.ok(diag.members.includes('a'));
  const solo = plan.signals.find((s) => s.name === 'solo');
  assert.ok(plan.externals.includes('external_x'));
  assert.equal(solo.scc, plan.sccs.find((s) => s.members.includes('solo')).id);
});

test('重复声明与初值冲突报错', () => {
  const plan = compile(`signal x = a\nsignal x = b\n`);
  assert.ok(plan.diagnostics.some((d) => d.code === 'DUPLICATE_SIGNAL'));
  const conflict = compile(`signal p = previous(z, true)\nsignal q = previous(z, false)\n`);
  assert.ok(conflict.diagnostics.some((d) => d.code === 'CONFLICTING_INITIAL'));
});

test('词法与语法错误带行号', () => {
  assert.throws(() => compile('signal x = @\n'), (e) => e instanceof LexError && /第 1 行/.test(e.message));
  assert.throws(() => compile('signal x =\n'), (e) => e instanceof ParseError);
});
