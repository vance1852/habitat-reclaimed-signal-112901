// 规程编译器：AST -> 编译产物（符号表、依赖图、SCC、安全诊断）。
// 关键职责：
//   1. 区分外部输入、上游源引用、previous 声明初值；
//   2. 对反复依赖（环内 SCC）按外部条件逐行枚举不动点，
//      判定唯一 / 靠保持值确定 / 多解等待 / 矛盾；
//   3. 一处环无法解释只隔离该 SCC，不影响独立支路。

import { parse, currentRefs, delayRefs } from './parser.mjs';
import { tarjan } from './scc.mjs';

const DEFAULT_ENUM_BITS = 18; // 自由变量 + 成员位 + 保持位的枚举上限

function astSource(node) {
  switch (node.kind) {
    case 'lit':
      return String(node.value);
    case 'ref':
      return node.name;
    case 'previous':
      return node.init === null || node.init === undefined
        ? `previous(${node.name})`
        : `previous(${node.name}, ${node.init})`;
    case 'not':
      return `not ${astSource(node.expr)}`;
    case 'and':
      return `(${astSource(node.left)} and ${astSource(node.right)})`;
    case 'or':
      return `(${astSource(node.left)} or ${astSource(node.right)})`;
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
}

// 编译期枚举专用求值：ref 取当前值，previous 取 $d: 保持槽。
function solveEval(node, env) {
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'ref':
      return env[node.name];
    case 'previous':
      return env[`$d:${node.name}`];
    case 'not':
      return !solveEval(node.expr, env);
    case 'and':
      return solveEval(node.left, env) && solveEval(node.right, env);
    case 'or':
      return solveEval(node.left, env) || solveEval(node.right, env);
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
}

function assignments(names) {
  const rows = [];
  const n = names.length;
  for (let bits = 0; bits < 2 ** n; bits += 1) {
    const env = {};
    names.forEach((name, i) => {
      env[name] = ((bits >> (n - 1 - i)) & 1) === 1;
    });
    rows.push(env);
  }
  return rows;
}

export function compile(source, opts = {}) {
  const enumBits = opts.enumBits ?? DEFAULT_ENUM_BITS;
  const ast = parse(source);
  const diagnostics = [];

  const signals = new Map();
  for (const stmt of ast.statements) {
    if (signals.has(stmt.name)) {
      diagnostics.push({
        code: 'DUPLICATE_SIGNAL',
        severity: 'error',
        message: `信号 ${stmt.name} 重复声明`,
        names: [stmt.name],
        lines: [stmt.line],
      });
    }
    const refs = new Set([...currentRefs(stmt.expr), ...currentRefs(stmt.guard)]);
    const delays = [...delayRefs(stmt.expr), ...delayRefs(stmt.guard)];
    signals.set(stmt.name, { ...stmt, refs, delays });
  }

  const defined = new Set(signals.keys());

  // 汇总 previous 初值声明：同一名字出现冲突初值则报错。
  const initials = new Map();
  for (const sig of signals.values()) {
    for (const d of sig.delays) {
      if (!initials.has(d.name)) initials.set(d.name, d.init);
      else if (initials.get(d.name) !== d.init) {
        diagnostics.push({
          code: 'CONFLICTING_INITIAL',
          severity: 'error',
          message: `previous(${d.name}) 的声明初值不一致`,
          names: [d.name],
          lines: [d.line],
        });
      }
    }
  }

  // 外部输入 = 被引用但未在规程内定义的名字。
  const externals = new Set();
  for (const sig of signals.values()) {
    for (const ref of sig.refs) {
      if (!defined.has(ref)) externals.add(ref);
    }
    for (const d of sig.delays) {
      if (!defined.has(d.name)) externals.add(d.name);
    }
  }

  // 同拍依赖图与 SCC。Tarjan 输出逆拓扑，这里再按 SCC 间依赖做一次拓扑排序，
  // 保证被依赖的分量（如上游 stop）排在环之前。
  const edges = [];
  for (const sig of signals.values()) {
    for (const ref of sig.refs) {
      if (defined.has(ref)) edges.push([sig.name, ref]);
    }
  }
  const { sccs: rawSccs, indexOf } = tarjan([...defined], edges);
  const sccDeps = new Map(rawSccs.map((s) => [s, new Set()]));
  for (const [from, to] of edges) {
    const a = indexOf.get(from);
    const b = indexOf.get(to);
    if (a !== b) sccDeps.get(rawSccs[a]).add(rawSccs[b]);
  }
  const ordered = [];
  const placed = new Set();
  const visit = (scc) => {
    if (placed.has(scc)) return;
    for (const dep of sccDeps.get(scc)) visit(dep);
    placed.add(scc);
    ordered.push(scc);
  };
  for (const scc of rawSccs) visit(scc);
  const sccs = ordered.map((scc, order) => ({ ...scc, id: order, order }));
  const sccIndexOf = new Map();
  sccs.forEach((scc) => scc.members.forEach((m) => sccIndexOf.set(m, scc.id)));

  for (const scc of sccs.filter((s) => s.cyclic)) {
    analyzeCycle(scc, signals, defined, externals, initials, enumBits, diagnostics);
  }

  const plan = {
    plant: ast.plant?.name ?? null,
    signals: [...signals.values()].map((sig) => ({
      name: sig.name,
      kind: sig.kind,
      line: sig.line,
      scc: sccIndexOf.get(sig.name),
      expr: sig.expr,
      guard: sig.guard,
      exprSource: astSource(sig.expr),
      guardSource: sig.guard ? astSource(sig.guard) : null,
      refs: [...sig.refs].sort(),
      delays: sig.delays.map((d) => ({ name: d.name, init: d.init, line: d.line })),
    })),
    externals: [...externals].sort(),
    initials: Object.fromEntries([...initials].map(([k, v]) => [k, v ?? null])),
    sccs,
    diagnostics,
    stats: {
      signalCount: signals.size,
      externalCount: externals.size,
      cyclicSccCount: sccs.filter((s) => s.cyclic).length,
      errorCount: diagnostics.filter((d) => d.severity === 'error').length,
      warningCount: diagnostics.filter((d) => d.severity === 'warning').length,
    },
  };
  return plan;
}

function analyzeCycle(scc, signals, defined, externals, initials, enumBits, diagnostics) {
  const memberSet = new Set(scc.members);
  const lines = [];
  const freeNames = new Set();
  const delayNames = new Set();

  for (const name of scc.members) {
    const sig = signals.get(name);
    lines.push(sig.line);
    for (const ref of sig.refs) {
      if (!memberSet.has(ref)) freeNames.add(ref);
    }
    for (const d of sig.delays) {
      delayNames.add(d.name);
      // 延迟槽里的外部名同样是环结论依赖的外部条件。
      if (!memberSet.has(d.name)) freeNames.add(d.name);
    }
  }

  const externalDeps = [...freeNames].filter((n) => externals.has(n)).sort();
  const sourceDeps = [...freeNames].filter((n) => defined.has(n)).sort();
  // 初值来源有两处：环成员表达式里的 previous，以及环外信号对环成员的 previous 声明。
  const initialNames = new Set(delayNames);
  for (const name of initials.keys()) {
    if (memberSet.has(name)) initialNames.add(name);
  }
  const initialDeps = [...initialNames].sort().map((name) => ({
    name,
    init: initials.get(name) ?? null,
  }));
  // 守卫关闭时成员要保持上一拍值；环成员里凡未给出 previous 初值的，首拍无法保持。
  const missingInitials = scc.members.filter((m) => {
    const v = initials.get(m);
    return v === undefined || v === null;
  });

  const bits = freeNames.size + delayNames.size + scc.members.length * 2;
  if (bits > enumBits) {
    diagnostics.push({
      code: 'CYCLE_ENUM_SKIPPED',
      severity: 'warning',
      message: `环 [${scc.members.join(', ')}] 变量位 ${bits} 超过枚举上限 ${enumBits}，未做逐条件判定`,
      scc: scc.id,
      members: scc.members,
      externals: externalDeps,
      sources: sourceDeps,
      initials: initialDeps,
      lines,
    });
    return;
  }

  // 自由变量：外部/上游当前值 + 环内 previous 延迟槽 + 每个成员的保持槽。
  const delayVars = [...delayNames].map((n) => `$d:${n}`);
  const holdVars = scc.members.map((m) => `$h:${m}`);
  const freeVarNames = [...freeNames, ...delayVars, ...holdVars];

  const rows = [];
  for (const freeEnv of assignments(freeVarNames)) {
    const condition = {};
    for (const name of freeNames) condition[name] = freeEnv[name];

    const solutions = [];
    for (const memberEnv of assignments(scc.members)) {
      const env = { ...freeEnv, ...memberEnv };
      let ok = true;
      for (const name of scc.members) {
        const sig = signals.get(name);
        const guardActive = !sig.guard || solveEval(sig.guard, env) === true;
        const rhs = guardActive
          ? solveEval(sig.expr, env)
          : env[`$h:${name}`]; // 守卫关闭：方程保持上一拍值
        if (rhs !== memberEnv[name]) {
          ok = false;
          break;
        }
      }
      if (ok) solutions.push({ ...memberEnv });
    }
    rows.push({ condition, solutions });
  }

  // 按当前外部条件（去掉延迟槽/保持槽）聚合。
  const grouped = new Map();
  for (const row of rows) {
    const key = JSON.stringify(row.condition);
    if (!grouped.has(key)) grouped.set(key, { condition: row.condition, solutionSets: [] });
    grouped.get(key).solutionSets.push(row.solutions);
  }

  const table = [];
  let hasAmbiguous = false;
  let hasContradiction = false;

  for (const group of grouped.values()) {
    const flat = group.solutionSets.flat();
    const noSolution = group.solutionSets.some((s) => s.length === 0);
    const multiSolution = group.solutionSets.some((s) => s.length > 1);
    const distinct = new Set(flat.map((s) => JSON.stringify(s))).size;

    let status;
    if (noSolution) {
      status = 'contradiction';
      hasContradiction = true;
    } else if (multiSolution) {
      status = 'ambiguous';
      hasAmbiguous = true;
    } else if (distinct > 1) {
      status = 'held'; // 每个保持值下唯一，但结果取决于上一拍历史
    } else {
      status = 'fixed';
    }
    table.push({
      status,
      condition: group.condition,
      candidates: multiSolution
        ? [...new Set(flat.map((s) => JSON.stringify(s)))].map((s) => JSON.parse(s))
        : undefined,
    });
  }

  const severity = hasContradiction ? 'error' : hasAmbiguous ? 'warning' : 'info';
  const code = hasContradiction
    ? 'CYCLE_CONTRADICTION'
    : hasAmbiguous
      ? 'CYCLE_AMBIGUOUS'
      : 'CYCLE_SAFE';

  diagnostics.push({
    code,
    severity,
    message: cycleMessage(scc, table, missingInitials),
    scc: scc.id,
    members: scc.members,
    externals: externalDeps,
    sources: sourceDeps,
    initials: initialDeps,
    missingInitials,
    table: table.sort((a, b) => a.status.localeCompare(b.status)),
    lines,
  });
}

function cycleMessage(scc, table, missingInitials) {
  const parts = [];
  const amb = table.filter((t) => t.status === 'ambiguous');
  const con = table.filter((t) => t.status === 'contradiction');
  const held = table.filter((t) => t.status === 'held');
  if (con.length) parts.push(`${con.length} 组外部条件下方程无解`);
  if (amb.length) parts.push(`${amb.length} 组外部条件下存在多个不动点，需等待现场证据`);
  if (held.length) parts.push(`${held.length} 组条件下由上一拍保持值唯一确定`);
  if (missingInitials.length) parts.push(`首拍保持值无声明初值：${missingInitials.join(', ')}`);
  return `环 [${scc.members.join(', ')}]：${parts.join('；') || '全部条件下唯一确定'}`;
}
