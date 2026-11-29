// Tarjan 强连通分量：返回 { sccs, indexOf }。
// sccs 按逆拓扑顺序排列（被依赖者在前），每个分量含节点名与是否成环标记。

export function tarjan(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n, []]));
  for (const [from, to] of edges) {
    if (adj.has(from) && adj.has(to)) adj.get(from).push(to);
  }

  let counter = 0;
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  const connect = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v)) {
      if (!index.has(w)) {
        connect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }

    if (low.get(v) === index.get(v)) {
      const members = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        members.push(w);
      } while (w !== v);
      const cyclic = members.length > 1 || adj.get(v).includes(v);
      sccs.push({ members: members.sort(), cyclic });
    }
  };

  for (const n of nodes) {
    if (!index.has(n)) connect(n);
  }

  const indexOf = new Map();
  sccs.forEach((scc, i) => {
    for (const m of scc.members) indexOf.set(m, i);
  });
  return { sccs, indexOf };
}
