import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PointTable } from '../src/pointTable.mjs';
import { loadWorkshop, buildTimeline } from '../src/workshop.mjs';
import { Interpreter } from '../src/interpreter.mjs';

test('点位表双向翻译，未映射名字原样保留', () => {
  const pt = new PointTable({ signals: { east: 'K3_EAST', west: 'K3_WEST' } });
  assert.equal(pt.toPoint('east'), 'K3_EAST');
  assert.equal(pt.toSignal('K3_WEST'), 'west');
  assert.equal(pt.toPoint('solo'), 'solo');
});

test('导入另一套点位表后同一份规程可继续推演', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workshop-alt-'));
  try {
    await cp('fixtures', dir, { recursive: true });
    const tablePath = join(dir, 'points.json');
    await writeFile(tablePath, JSON.stringify({
      signals: {
        inlet_loss: 'DI01_INLET_LOSS',
        gate_in: 'DI02_GATE_ENABLE',
        request_south: 'DI03_SOUTH_REQ',
        east: 'KV10_EAST',
        west: 'KV11_WEST',
      },
      cases: { off: 'SCENE_OFF', run: 'SCENE_RUN' },
    }));

    const workshop = await loadWorkshop(dir, { pointTablePath: tablePath });
    const timeline = buildTimeline(workshop.records, workshop.pointTable);
    const interp = new Interpreter(workshop.plan);
    const results = timeline.map((f) => interp.step(f.inputs));

    // 抽象语义不变：off 拍停供，环唯一 false。
    const off = results.find((_, i) => timeline[i].id === 'off');
    assert.equal(off.values.east, false);
    // 输出可装饰为新点位名。
    assert.equal(workshop.pointTable.decorate(off.values).KV10_EAST, false);
  } finally {
    rm(dir, { recursive: true, force: true });
  }
});

test('点位表中重复实际点名被识别', () => {
  const pt = new PointTable({ signals: { east: 'PX', west: 'PX' } });
  assert.equal(pt.duplicates.length, 1);
  assert.deepEqual(pt.duplicates[0].signals.sort(), ['east', 'west']);
});

test('免校验模式可读取无 manifest 的资料目录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workshop-plain-'));
  try {
    await cp('fixtures', dir, { recursive: true });
    await rm(join(dir, 'manifest.json'));
    const workshop = await loadWorkshop(dir, { verify: false });
    assert.equal(workshop.plan.plant, 'wetland');
    assert.equal(workshop.plan.stats.signalCount, 5);
  } finally {
    rm(dir, { recursive: true, force: true });
  }
});
