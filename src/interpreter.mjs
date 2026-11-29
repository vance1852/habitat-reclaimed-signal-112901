// 规程解释器：逐拍求值编译产物。
// 每拍输入为外部条件映射；previous 读上一拍确证值，第一拍用声明初值。
// 环内 SCC 先求不动点：唯一即采用，多解且历史能裁定则采用，
// 否则挂起该 SCC（语义等待），独立支路照常求值。

import { evalNode } from './eval3.mjs';

export class Interpreter {
  constructor(plan) {
    this.plan = plan;
    this.byName = new Map(plan.signals.map((s) => [s.name, s]));
    this.tick = 0;
    this.history = [{}]; // history[t] 为第 t 拍确证值
    this.ticks = [];
  }

  step(externalInput = {}) {
    this.tick += 1;
    const t = this.tick;
    const delay = new Map(Object.entries(this.history[t - 1] ?? {}));
    const current = new Map();
    const waits = [];

    const recordWait = (kind, names, detail) => {
      waits.push({ kind, names: [...new Set(names)], ...detail });
    };

    const blocked = new Set(); // 被挂起 SCC 或未知上游波及的定义名

    for (const scc of this.plan.sccs) {
      if (!scc.cyclic) {
        for (const name of scc.members) this.evalOne(name, current, delay, externalInput, blocked, waits, recordWait);
        continue;
      }
      this.evalCycle(scc, current, delay, externalInput, blocked, waits, recordWait);
    }

    const values = Object.fromEntries(current);
    this.history[t] = values;

    const result = {
      tick: t,
      inputs: { ...externalInput },
      values,
      waits,
      branchActions: this.plan.signals
        .filter((s) => s.kind === 'branch' && values[s.name] === true)
        .map((s) => s.name),
    };
    this.ticks.push(result);
    return result;
  }

  evalOne(name, current, delay, externalInput, blocked, waits, recordWait) {
    if (current.has(name)) return;
    const sig = this.byName.get(name);

    // 上游被挂起：本信号一并置 null，但等待原因仍归到源头。
    const refs = this.refNames(sig);
    if (refs.some((r) => blocked.has(r))) {
      current.set(name, null);
      blocked.add(name);
      return;
    }

    const env = this.makeEnv(current, delay, externalInput);
    if (sig.guard) {
      const guard = evalNode(sig.guard, env.current, env.delay);
      if (guard === false) {
        const held = this.heldValue(name, delay);
        if (held === null) {
          current.set(name, null);
          blocked.add(name);
          recordWait('semantic', [name], {
            code: 'GUARD_CLOSED_NO_HISTORY',
            reason: `信号 ${name} 的 when 守卫关闭，需保持上一拍值，但首拍无声明初值`,
            scc: sig.scc,
          });
        } else {
          current.set(name, held);
        }
        return;
      }
      if (guard === null) {
        current.set(name, null);
        blocked.add(name);
        recordWait('semantic', [name], {
          code: 'GUARD_UNKNOWN',
          reason: `信号 ${name} 的 when 守卫依赖尚未确定的同拍信号`,
          scc: sig.scc,
        });
        return;
      }
    }

    const value = evalNode(sig.expr, env.current, env.delay);
    if (value === null) {
      const missing = this.missingInputs(sig, env, externalInput);
      current.set(name, null);
      blocked.add(name);
      recordWait(missing.kind, [name], {
        code: missing.code,
        reason: missing.reason,
        missing: missing.names,
        scc: sig.scc,
      });
      return;
    }
    current.set(name, value);
  }

  evalCycle(scc, current, delay, externalInput, blocked, waits, recordWait) {
    const sigs = scc.members.map((m) => this.byName.get(m));

    // 上游外部输入是否齐全。
    const upstreamMissing = [];
    for (const sig of sigs) {
      for (const ref of this.refNames(sig)) {
        if (!scc.members.includes(ref) && !this.byName.has(ref)) {
          if (externalInput[ref] === undefined) upstreamMissing.push(ref);
        }
      }
      for (const d of sig.delays) {
        if (externalInput[d.name] === undefined && !delay.has(d.name) &&
            (d.init === null || d.init === undefined) && !this.plan.initials[d.name]) {
          upstreamMissing.push(d.name);
        }
      }
    }
    if (upstreamMissing.length) {
      for (const name of scc.members) {
        current.set(name, null);
        blocked.add(name);
      }
      recordWait('readback', scc.members, {
        code: 'EXTERNAL_INPUT_MISSING',
        reason: `环 [${scc.members.join(', ')}] 的外部条件缺失，无法判定不动点`,
        missing: [...new Set(upstreamMissing)],
        scc: scc.id,
      });
      return;
    }

    // 上游定义信号若被其他挂起点波及，整个 SCC 语义等待。
    const blockedUpstream = sigs
      .flatMap((s) => this.refNames(s))
      .filter((r) => blocked.has(r));
    if (blockedUpstream.length) {
      for (const name of scc.members) {
        current.set(name, null);
        blocked.add(name);
      }
      recordWait('semantic', scc.members, {
        code: 'UPSTREAM_BLOCKED',
        reason: `环 [${scc.members.join(', ')}] 的上游信号 ${[...new Set(blockedUpstream)].join(', ')} 已挂起`,
        scc: scc.id,
      });
      return;
    }

    // 守卫关闭时的保持值：真实历史优先，首拍退回 previous 声明初值。
    const held = Object.fromEntries(scc.members.map((m) => [m, this.heldValue(m, delay)]));
    // 不动点裁定只认真实历史，声明初值不能凭空决定守卫开启时选哪个解。
    const history = Object.fromEntries(scc.members.map((m) => [m, delay.has(m) ? delay.get(m) : null]));

    const solutions = [];
    const n = scc.members.length;
    for (let bits = 0; bits < 2 ** n; bits += 1) {
      const trial = {};
      scc.members.forEach((name, i) => {
        trial[name] = ((bits >> (n - 1 - i)) & 1) === 1;
      });
      // 每轮试解都基于最新 current 重建环境，确保已求值的上游（如 stop）可见。
      const base = this.makeEnv(current, delay, externalInput);
      const merged = new Map();
      for (const [k, v] of base.current.entries()) merged.set(k, v === undefined ? null : v);
      for (const [k, v] of Object.entries(trial)) merged.set(k, v);
      let ok = true;
      for (const sig of sigs) {
        const guardActive = !sig.guard || evalNode(sig.guard, merged, base.delay) === true;
        let rhs;
        if (guardActive) {
          rhs = evalNode(sig.expr, merged, base.delay);
        } else {
          // 守卫关闭：方程不生效，成员必须等于保持值；保持值未知则该试解无效。
          if (held[sig.name] === null) {
            ok = false;
            break;
          }
          rhs = held[sig.name];
        }
        if (rhs !== trial[sig.name]) {
          ok = false;
          break;
        }
      }
      if (ok) solutions.push(trial);
    }

    if (solutions.length === 1) {
      Object.entries(solutions[0]).forEach(([k, v]) => current.set(k, v));
      return;
    }

    if (solutions.length > 1) {
      // 逐成员用真实历史过滤：任一有历史的成员都能参与裁定。
      const constraints = scc.members.filter((m) => history[m] !== null);
      let candidates = solutions;
      if (constraints.length) {
        candidates = solutions.filter((s) => constraints.every((m) => s[m] === history[m]));
      }
      if (candidates.length === 1) {
        Object.entries(candidates[0]).forEach(([k, v]) => current.set(k, v));
        return;
      }
      for (const name of scc.members) {
        current.set(name, null);
        blocked.add(name);
      }
      // 有历史约束却筛不出候选，说明历史状态已不属于当前方程的任何不动点，
      // 本质仍是语义无法裁定（而不是方程矛盾），统一报歧义并附候选供值班员裁决。
      recordWait('semantic', scc.members, {
        code: constraints.length === 0 ? 'CYCLE_AMBIGUOUS' : 'CYCLE_AMBIGUOUS',
        reason: constraints.length === 0
          ? `环 [${scc.members.join(', ')}] 在当前外部条件下有 ${solutions.length} 个不动点，且无历史保持值可裁定`
          : candidates.length === 0
            ? `环 [${scc.members.join(', ')}] 的上一拍保持值与当前所有不动点都不一致，需现场证据裁定`
            : `环 [${scc.members.join(', ')}] 在当前外部条件下有 ${candidates.length} 个不动点，语言语义不足以裁定`,
        candidates: solutions,
        scc: scc.id,
      });
      return;
    }

    for (const name of scc.members) {
      current.set(name, null);
      blocked.add(name);
    }
    recordWait('semantic', scc.members, {
      code: 'CYCLE_NO_FIXED_POINT',
      reason: `环 [${scc.members.join(', ')}] 在当前外部条件下无不动点（方程相互矛盾）`,
      scc: scc.id,
    });
  }

  makeEnv(current, delay, externalInput) {
    const mergedCurrent = new Map(current);
    for (const [k, v] of Object.entries(externalInput)) {
      // 外部输入补进当前环境；规程内定义名以求值结果为准，不被外部同名键覆盖。
      if (!this.byName.has(k)) mergedCurrent.set(k, v);
      else if (!mergedCurrent.has(k)) mergedCurrent.set(k, v === undefined ? null : v);
    }
    // 外部输入里未给出的外部名显式置 null，触发读回等待而非 undefined 崩溃。
    for (const name of this.plan.externals) {
      if (!mergedCurrent.has(name)) mergedCurrent.set(name, null);
    }
    const mergedDelay = new Map(delay);
    for (const [k, v] of Object.entries(this.plan.initials)) {
      if (!mergedDelay.has(k) && v !== null) mergedDelay.set(k, v);
    }
    return { current: mergedCurrent, delay: mergedDelay };
  }

  heldValue(name, delay) {
    if (delay.has(name)) return delay.get(name);
    const init = this.plan.initials[name];
    return init === undefined || init === null ? null : init;
  }

  refNames(sig) {
    return sig.refs;
  }

  missingInputs(sig, env) {
    const refs = this.refNames(sig);
    const externalMissing = refs.filter((r) =>
      !this.byName.has(r) && env.current.get(r) === null);
    if (externalMissing.length) {
      return {
        kind: 'readback',
        code: 'EXTERNAL_INPUT_MISSING',
        names: externalMissing,
        reason: `外部读回 ${externalMissing.join(', ')} 未提供`,
      };
    }
    const delayed = sig.delays ?? [];
    const delayMissing = delayed
      .filter((d) => !env.delay.has(d.name) && d.init === null)
      .map((d) => d.name);
    if (delayMissing.length) {
      return {
        kind: 'readback',
        code: 'DELAY_NO_INITIAL',
        names: delayMissing,
        reason: `延迟信号 ${delayMissing.join(', ')} 首拍无声明初值且无历史`,
      };
    }
    return {
      kind: 'semantic',
      code: 'UPSTREAM_UNKNOWN',
      names: refs,
      reason: `同拍上游信号尚不能确定`,
    };
  }
}

export function run(plan, inputByTick) {
  const interp = new Interpreter(plan);
  const out = [];
  for (const input of inputByTick) out.push(interp.step(input));
  return out;
}
