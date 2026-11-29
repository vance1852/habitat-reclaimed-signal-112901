import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadWorkshop, buildTimeline } from '../src/workshop.mjs';
import { Interpreter } from '../src/interpreter.mjs';
import { evaluateFromRecords } from '../src/target.mjs';

const DIR = join('examples', 'alt-station');

test('备用工位：清单校验通过，点位表把抽象名翻译成实际点名', async () => {
  const workshop = await loadWorkshop(DIR, {
    pointTablePath: join(DIR, 'points.json'),
  });
  assert.equal(workshop.plan.plant, 'wetland_b');
  assert.equal(workshop.pointTable.toPoint('east'), 'KV10_EAST');
  assert.equal(workshop.pointTable.toSignal('KV11_WEST'), 'west');

  const timeline = buildTimeline(workshop.records, workshop.pointTable);
  const interp = new Interpreter(workshop.plan);
  const sim = timeline.map((f) => interp.step(f.inputs));

  // off 拍停供：环唯一 false，输出可装饰为实际点名。
  const off = sim[0];
  assert.equal(off.values.east, false);
  assert.equal(workshop.pointTable.decorate(off.values).KV10_EAST, false);

  // run 拍守卫开启且上游可用：环多解，语义等待；south 独立支路照常为 true。
  const run = sim[1];
  assert.equal(run.values.east, null);
  assert.equal(run.waits[0].kind, 'semantic');
  assert.equal(run.values.south, true);
});

test('备用工位：逐项更新枚举安全顺序，危险顺序被预留流量双计拦下', async () => {
  const { records } = await loadWorkshop(DIR);
  const safe = evaluateFromRecords(records, 'serial');
  assert.equal(safe.acceptable, true);
  assert.deepEqual(safe.safeOrders, [['east', 'west']]);

  const unsafe = evaluateFromRecords(records, 'serial', ['west', 'east']);
  assert.equal(unsafe.acceptable, false);
  assert.ok(unsafe.transientViolations.some((v) => v.code === 'FLOW_DOUBLE_COUNT'));
});
