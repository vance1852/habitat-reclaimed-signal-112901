// 台账与设备转换：合成工位不接真实设备，只根据 ack / confirmed 记录推演。
// 每个闸的证据链：
//   intent（打算发的动作）-> ack（报文到达，未确证）-> confirmed（读回确证的实际转换）
// 部分传感读数下，没有读回证据覆盖的拍区间记为“无法定位水量”。
// 等待原因三类：
//   semantic  —— 语言语义本身无法裁定（多不动点 / 守卫关闭无初值）
//   device    —— 设备转换尚未完成（命令已发、ack 已到但 confirmed 未到）
//   readback  —— 读回证据不足（既无 ack 也无 confirmed）

export class Ledger {
  constructor({ gates, confirmedBefore, interlock = null, flow = null }) {
    this.gates = gates;
    this.interlock = interlock;
    this.flow = flow;
    this.tick = confirmedBefore?.tick ?? 0;
    this.actual = {};
    this.evidenceStart = this.tick; // 确证状态覆盖的起始拍
    for (const g of gates) this.actual[g] = confirmedBefore?.[g] ?? null;
    this.initial = { ...this.actual };
    this.intents = new Map();   // tick -> [{ gate, value }]
    this.acks = new Map();      // tick -> Set(gate)
    this.confirmed = new Map(); // tick -> Map(gate, value)
  }

  // 值班员按实际状态重新下发下一拍：返回与确证状态不符、需要重新下发的闸。
  planNextTick(desiredState) {
    const commands = [];
    for (const gate of this.gates) {
      const actual = this.actual[gate];
      if (actual === null) {
        commands.push({ gate, value: desiredState[gate], reason: 'readback', detail: '无确证状态，按期望状态重发' });
      } else if (desiredState[gate] !== undefined && desiredState[gate] !== actual) {
        commands.push({ gate, value: desiredState[gate], reason: 'reissue', detail: `确证值 ${actual} 与期望 ${desiredState[gate]} 不符` });
      }
    }
    return commands;
  }

  // 记录“打算发的动作”，等待在 replay 时按截止拍判定，避免把未来的读回提前计入。
  dispatch(tick, commands) {
    this.intents.set(tick, commands.map((c) => ({ ...c })));
  }

  // 截止到 untilTick 的等待判定：ack 已到而同值 confirmed 未到 -> device；
  // 两者皆无 -> readback；同值 confirmed 已到 -> 不等待。
  collectWaits(untilTick) {
    const waits = [];
    for (const [tick, commands] of [...this.intents.entries()].sort((a, b) => a[0] - b[0])) {
      if (tick > untilTick) continue;
      for (const cmd of commands) {
        const evidence = this.evidenceFor(cmd.gate, tick, untilTick);
        if (evidence.confirmed) continue;
        waits.push({
          tick,
          gate: cmd.gate,
          kind: evidence.acked ? 'device' : 'readback',
          code: evidence.acked ? 'AWAITING_DEVICE_TRANSITION' : 'NO_EVIDENCE',
          reason: evidence.acked
            ? `闸 ${cmd.gate} 报文已到达，等待设备转换与读回确证`
            : `闸 ${cmd.gate} 既无 ack 也无 confirmed，读回证据不足`,
        });
      }
    }
    return waits;
  }

  ingest(records) {
    for (const rec of records) {
      if (rec.ack !== undefined) {
        if (!this.acks.has(rec.tick)) this.acks.set(rec.tick, new Set());
        this.acks.set(rec.tick, new Set([...this.acks.get(rec.tick), rec.gate]));
      }
      if (rec.confirmed !== undefined) {
        if (!this.confirmed.has(rec.tick)) this.confirmed.set(rec.tick, new Map());
        this.confirmed.get(rec.tick).set(rec.gate, rec.confirmed);
      }
    }
  }

  // 推演到某一拍：合并该拍之前/之内的 confirmed，输出动作、转换与无法定位区间。
  replay(untilTick) {
    const intents = [];
    const transitions = [];
    const confirmedTicks = [...this.confirmed.keys()].sort((a, b) => a - b);
    const lastConfirmedTick = confirmedTicks.length ? Math.max(...confirmedTicks) : this.evidenceStart;

    // 逐拍合并确证转换，并同步实例的实际状态供 planNextTick 使用。
    const actualByTick = {};
    const state = { ...this.initial };
    for (let t = this.evidenceStart; t <= untilTick; t += 1) {
      const map = this.confirmed.get(t);
      if (map) {
        for (const [gate, value] of map) {
          transitions.push({
            tick: t,
            gate,
            from: state[gate],
            to: value,
            evidence: 'confirmed',
          });
          state[gate] = value;
        }
      }
      actualByTick[t] = { ...state };
    }
    Object.assign(this.actual, state);
    this.tick = untilTick;

    for (const [tick, commands] of [...this.intents.entries()].sort((a, b) => a[0] - b[0])) {
      if (tick > untilTick) continue;
      for (const cmd of commands) {
        intents.push({ tick, gate: cmd.gate, intended: cmd.value, status: this.intentStatus(cmd, tick, untilTick) });
      }
    }

    const unlocatableIntervals = this.computeUnlocatable(untilTick, lastConfirmedTick);
    const waits = this.collectWaits(untilTick);

    return {
      evidenceStart: this.evidenceStart,
      untilTick,
      actual: actualByTick[untilTick] ?? { ...this.initial },
      actualByTick,
      intents,
      transitions,
      unlocatableIntervals,
      waits,
    };
  }

  intentStatus(cmd, tick, untilTick = Number.POSITIVE_INFINITY) {
    const evidence = this.evidenceFor(cmd.gate, tick, untilTick);
    if (evidence.confirmed) return 'confirmed';
    if (evidence.mismatch) return 'confirmed_mismatch';
    return evidence.acked ? 'acked' : 'dispatched';
  }

  // 汇总某意图之后、下一意图之前、且不晚于 untilTick 的证据：
  // 是否有 ack，首个同值 confirmed，以及异值转换。异值转换不能抵账当前意图。
  evidenceFor(gate, atOrAfterTick, untilTick = Number.POSITIVE_INFINITY) {
    const laterIntent = [...this.intents.keys()]
      .filter((t) => t > atOrAfterTick)
      .sort((a, b) => a - b)[0];
    const horizon = laterIntent === undefined ? untilTick : Math.min(untilTick, laterIntent);
    const intentValue = this.intents.get(atOrAfterTick)?.find((c) => c.gate === gate)?.value;
    let acked = false;
    let confirmed = null;
    let mismatch = null;
    for (const tick of [...new Set([...this.confirmed.keys(), ...this.acks.keys()])].sort((a, b) => a - b)) {
      if (tick < atOrAfterTick || tick > horizon) continue;
      if (!acked && this.acks.get(tick)?.has(gate)) acked = true;
      if (this.confirmed.get(tick)?.has(gate)) {
        const value = this.confirmed.get(tick).get(gate);
        if (value === intentValue) {
          if (!confirmed) confirmed = { tick, value };
        } else if (!mismatch) {
          mismatch = { tick, value };
        }
      }
    }
    return { acked, confirmed, mismatch };
  }

  // 无法定位水量的区间：某闸在区间内只有意图/报文而无 confirmed 覆盖。
  computeUnlocatable(untilTick, lastConfirmedTick) {
    const intervals = [];
    for (const gate of this.gates) {
      const confirmedTicksForGate = [...this.confirmed.entries()]
        .filter(([, map]) => map.has(gate))
        .map(([tick]) => tick)
        .sort((a, b) => a - b);
      const intentTicks = [...this.intents.entries()]
        .filter(([, cmds]) => cmds.some((c) => c.gate === gate))
        .map(([tick]) => tick);

      for (const tick of intentTicks) {
        const nextConfirmed = confirmedTicksForGate.find((ct) => ct >= tick);
        const end = nextConfirmed ?? Math.min(untilTick, Math.max(tick, lastConfirmedTick + 1));
        if (!nextConfirmed || nextConfirmed > tick) {
          const start = tick;
          const stop = nextConfirmed ?? Math.max(end, tick + 1);
          intervals.push({
            gate,
            fromTick: start,
            toTick: stop,
            reason: nextConfirmed ? 'BETWEEN_INTENT_AND_CONFIRMED' : 'NO_CONFIRMATION',
            detail: nextConfirmed
              ? `闸 ${gate} 在拍 ${start} 下发，拍 ${nextConfirmed} 才读回确证，区间内水量无法定位`
              : `截至拍 ${untilTick} 未收到闸 ${gate} 的 confirmed 读回`,
          });
        }
      }
    }
    return intervals;
  }

  findAck(gate, atOrAfterTick) {
    for (const tick of [...this.acks.keys()].sort((a, b) => a - b)) {
      if (tick >= atOrAfterTick && this.acks.get(tick).has(gate)) return tick;
    }
    return null;
  }
}
