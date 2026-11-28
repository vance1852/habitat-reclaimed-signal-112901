import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from './input.mjs';

test("两类目标动作粒度不同，旧闸到达回执与另一闸实际读回处于同拍。", async () => {
  const { records } = await readInput();
  assert.notEqual(records.targets.group.atomic, records.targets.serial.atomic);
  assert.equal(records.records[0].tick, records.records[1].tick);
  assert.equal(records.records[0].confirmed, undefined);
});
