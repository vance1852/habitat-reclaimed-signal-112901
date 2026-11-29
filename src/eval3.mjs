// Kleene 三值布尔求值：true / false / null（null 表示尚无证据）。
// 同拍引用走 current 环境，previous(...) 走 delay 环境，
// delay 环境缺失时退回表达式声明的初值，仍无则为 null。

export function evalNode(node, current, delay) {
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'ref':
      return current.has(node.name) ? current.get(node.name) : null;
    case 'previous': {
      if (delay.has(node.name)) return delay.get(node.name);
      return node.init === null || node.init === undefined ? null : node.init;
    }
    case 'not': {
      const v = evalNode(node.expr, current, delay);
      return v === null ? null : !v;
    }
    case 'and': {
      const l = evalNode(node.left, current, delay);
      const r = evalNode(node.right, current, delay);
      if (l === false || r === false) return false;
      if (l === true && r === true) return true;
      return null;
    }
    case 'or': {
      const l = evalNode(node.left, current, delay);
      const r = evalNode(node.right, current, delay);
      if (l === true || r === true) return true;
      if (l === false && r === false) return false;
      return null;
    }
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
}

// 纯布尔版本，用于编译期枚举（所有名字都必须有确定布尔值）。
export function evalBool(node, env) {
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'ref':
      if (!(node.name in env)) throw new Error(`枚举环境缺少 ${node.name}`);
      return env[node.name];
    case 'previous':
      if (node.name in env) return env[node.name];
      if (node.init !== null && node.init !== undefined) return node.init;
      throw new Error(`枚举环境缺少延迟值 ${node.name}`);
    case 'not':
      return !evalBool(node.expr, env);
    case 'and':
      return evalBool(node.left, env) && evalBool(node.right, env);
    case 'or':
      return evalBool(node.left, env) || evalBool(node.right, env);
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
}

// 环境里出现 null 时，判断一个表达式依赖的未知名字集合，用于等待归因。
export function unknownRefs(node, env, out = new Set()) {
  if (!node) return out;
  switch (node.kind) {
    case 'ref':
      if (env.get(node.name) === null || !env.has(node.name)) out.add(node.name);
      break;
    case 'previous':
      if (!env.has(node.name) && (node.init === null || node.init === undefined)) {
        out.add(node.name);
      }
      break;
    case 'not':
      unknownRefs(node.expr, env, out);
      break;
    case 'and':
    case 'or':
      unknownRefs(node.left, env, out);
      unknownRefs(node.right, env, out);
      break;
    case 'lit':
      break;
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
  return out;
}
