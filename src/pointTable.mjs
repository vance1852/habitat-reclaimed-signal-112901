// 点位表：规程使用抽象点名，现场点位表提供抽象名 <-> 实际点名的别名。
// 值班员导入另一套点位表后，同一份规程可继续推演，无需改规程文本。
// 点位表形态（JSON）：
// {
//   "signals": { "east": "K3_GATE_EAST", ... },
//   "cases":   { "off": "SCENE_OFF", ... }
// }

export class PointTable {
  constructor(table = {}) {
    this.signalToPoint = new Map(Object.entries(table.signals ?? {}));
    this.pointToSignal = new Map([...this.signalToPoint].map(([k, v]) => [v, k]));
    this.caseToPoint = new Map(Object.entries(table.cases ?? {}));
    this.pointToCase = new Map([...this.caseToPoint].map(([k, v]) => [v, k]));
    this.duplicates = [];
    this.checkDuplicates(table);
  }

  checkDuplicates(table) {
    const seen = new Map();
    for (const [k, v] of Object.entries(table.signals ?? {})) {
      if (seen.has(v)) this.duplicates.push({ point: v, signals: [seen.get(v), k] });
      seen.set(v, k);
    }
  }

  // 规程/记录里的抽象名 -> 实际点名（无映射时原样返回）。
  toPoint(name) {
    return this.signalToPoint.get(name) ?? name;
  }

  // 实际点名 -> 抽象名（无映射时原样返回，便于混用）。
  toSignal(point) {
    return this.pointToSignal.get(point) ?? point;
  }

  // 整份外部输入记录的键名从实际点名翻回抽象名。
  normalizeInput(record) {
    const out = {};
    for (const [k, v] of Object.entries(record)) out[this.toSignal(k)] = v;
    return out;
  }

  // 推演结果里的抽象名翻成实际点名，用于台账展示。
  decorate(values) {
    const out = {};
    for (const [k, v] of Object.entries(values)) out[this.toPoint(k)] = v;
    return out;
  }
}
