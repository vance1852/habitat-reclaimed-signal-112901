// 合成工位加载入口：在既有 input.mjs（SHA-256 校验读取）之上，
// 增加规程编译与可选点位表。另一个资料目录只要保持相同格式即可整体替换。

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readInput } from '../input.mjs';
import { compile } from './compiler.mjs';
import { PointTable } from './pointTable.mjs';

export async function loadWorkshop(folder = 'fixtures', { verify = true, pointTablePath = null } = {}) {
  let source;
  let records;
  if (verify) {
    const input = await readInput(folder);
    source = input.source;
    records = input.records;
  } else {
    source = await readFile(join(folder, 'program.txt'));
    records = JSON.parse(await readFile(join(folder, 'records.json'), 'utf8'));
  }

  const plan = compile(source);
  let pointTable = new PointTable();
  if (pointTablePath) {
    const table = JSON.parse(await readFile(pointTablePath, 'utf8'));
    pointTable = new PointTable(table);
  }
  return { source, records, plan, pointTable };
}

// 把 records.json 的 cases + signals 时间线翻译成解释器逐拍外部输入。
export function buildTimeline(records, pointTable = new PointTable()) {
  const cases = new Map(records.cases.map((c) => [c.id, c]));
  return records.signals.map((frame) => {
    const scene = cases.get(frame.id);
    if (!scene) throw new Error(`记录引用了未定义的工况 ${frame.id}`);
    const { id, ...inputs } = scene;
    void id;
    return { tick: frame.tick, id: frame.id, inputs: pointTable.normalizeInput(inputs) };
  });
}
