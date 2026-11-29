// 目标模拟台：把一版闸位计划（from -> to）提交给两种能力的目标。
//   group（整组生效）：只校验最终状态，整组要么全生效要么全拒绝；
//   serial（逐项更新）：按顺序逐闸动作，每一步中间状态都必须满足互锁与预留流量，
//     临时打开两个互斥闸导致同一段预留流量被算两次，即使最终状态正确也判不可接受。
// 纯逻辑推演，不产生任何现场操作。

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const head = items[i];
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([head, ...tail]);
  }
  return out;
}

function stateChecks(state, { interlock = null, flow = null }) {
  const violations = [];

  if (interlock?.gatePair) {
    const open = interlock.gatePair.filter((g) => state[g] === true);
    if (open.length > interlock.maxOpen) {
      violations.push({
        code: 'INTERLOCK_BREACH',
        message: `互锁闸对 ${interlock.gatePair.join('/')} 同时打开 ${open.length} 个，超过上限 ${interlock.maxOpen}`,
        gates: open,
      });
    }
  }

  if (flow?.pairs) {
    for (const pair of flow.pairs) {
      const open = pair.filter((g) => state[g] === true);
      if (open.length > flow.limit) {
        violations.push({
          code: 'FLOW_DOUBLE_COUNT',
          message: `预留流量闸对 ${pair.join('/')} 同时打开，同一段预留流量被计算 ${open.length} 次，上限 ${flow.limit}`,
          gates: open,
          pair,
        });
      }
    }
  }
  return violations;
}

export function evaluateTarget({ from, to, interlock = null, flow = null, mode = 'group', order = null }) {
  const gates = Object.keys(to);
  const moves = gates.filter((g) => from[g] !== to[g]);
  const finalViolations = stateChecks(to, { interlock, flow });

  if (mode === 'group') {
    return {
      mode,
      acceptable: finalViolations.length === 0,
      gateMoves: moves.length,
      moves,
      finalState: { ...to },
      violations: finalViolations,
      transientViolations: [],
      steps: [],
      safeOrders: [],
    };
  }

  // serial：枚举或采用指定顺序，逐步检查中间状态。
  // gateMoves 取 records 目标语义：serial 每拍只逐项下发 1 个动作，整组剩余动作后续拍继续。
  const candidateOrders = order ? [order] : permutations(moves);
  const safeOrders = [];
  const evaluations = candidateOrders.map((candidate) => {
    const state = { ...from };
    const steps = [];
    const transientViolations = [];
    for (const gate of candidate) {
      const before = state[gate];
      state[gate] = to[gate];
      const stepViolations = stateChecks(state, { interlock, flow });
      steps.push({ gate, before, after: state[gate], state: { ...state }, violations: stepViolations });
      for (const v of stepViolations) {
        transientViolations.push({ ...v, atGate: gate, intermediateState: { ...state } });
      }
    }
    const ok = transientViolations.length === 0 && finalViolations.length === 0;
    if (ok) safeOrders.push(candidate);
    return { order: candidate, steps, transientViolations, acceptable: ok };
  });

  const chosen = order
    ? evaluations[0]
    : (evaluations.find((e) => e.acceptable) ?? evaluations[0]);

  return {
    mode: 'serial',
    acceptable: chosen.acceptable,
    gateMoves: 1, // 逐项更新：本拍只提交 1 项，剩余动作在后续拍
    totalMoves: moves.length,
    moves,
    finalState: { ...to },
    violations: finalViolations,
    order: chosen.order,
    steps: chosen.steps,
    transientViolations: chosen.transientViolations,
    candidateOrders: evaluations,
    safeOrders,
  };
}

// 便捷封装：按 records.json 的 targets/plan/interlock/flow 结构直接评估。
export function evaluateFromRecords(records, targetKey, order = null) {
  const target = records.targets[targetKey];
  return evaluateTarget({
    from: records.plan.from,
    to: records.plan.to,
    interlock: records.interlock,
    flow: records.flow,
    mode: target.atomic ? 'group' : 'serial',
    order,
  });
}
