// 规程语法分析：token -> AST。
// 支持的声明形态：
//   plant <名称>
//   signal <id> = <表达式> [when <守卫表达式>]
//   branch <id> = <表达式>
// 表达式：and / or / not / 括号 / 布尔字面量 / 外部引用 / previous(id[, 初值])

import { tokenize } from './lexer.mjs';

export class ParseError extends Error {
  constructor(message, line) {
    super(`${message}（第 ${line} 行）`);
    this.name = 'ParseError';
    this.line = line;
  }
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek() {
    return this.tokens[this.pos];
  }

  next() {
    const t = this.tokens[this.pos];
    this.pos += 1;
    return t;
  }

  expect(type) {
    const t = this.peek();
    if (t.type !== type) {
      throw new ParseError(`期望 ${type}，实际读到 ${t.type} ${JSON.stringify(t.value)}`, t.line);
    }
    return this.next();
  }

  skipNewlines() {
    while (this.peek().type === 'NEWLINE') this.next();
  }

  parseProgram() {
    const ast = { plant: null, statements: [] };
    this.skipNewlines();

    if (this.peek().type === 'PLANT') {
      const line = this.next().line;
      const name = this.expect('IDENT').value;
      ast.plant = { name, line };
      this.expect('NEWLINE');
      this.skipNewlines();
    }

    while (this.peek().type !== 'EOF') {
      ast.statements.push(this.parseStatement());
      this.skipNewlines();
    }
    return ast;
  }

  parseStatement() {
    const head = this.next();
    const name = this.expect('IDENT').value;
    this.expect('EQUALS');
    const expr = this.parseExpr();
    let guard = null;
    if (this.peek().type === 'WHEN') {
      const t = this.next();
      guard = this.parseExpr();
      guard.line = t.line;
    }
    this.expect('NEWLINE');
    return { kind: head.type.toLowerCase(), name, expr, guard, line: head.line };
  }

  parseExpr() {
    return this.parseOr();
  }

  parseOr() {
    let node = this.parseAnd();
    while (this.peek().type === 'OR') {
      const t = this.next();
      const right = this.parseAnd();
      node = { kind: 'or', left: node, right, line: t.line };
    }
    return node;
  }

  parseAnd() {
    let node = this.parseUnary();
    while (this.peek().type === 'AND') {
      const t = this.next();
      const right = this.parseUnary();
      node = { kind: 'and', left: node, right, line: t.line };
    }
    return node;
  }

  parseUnary() {
    const t = this.peek();
    if (t.type === 'NOT') {
      this.next();
      return { kind: 'not', expr: this.parseUnary(), line: t.line };
    }
    return this.parsePrimary();
  }

  parsePrimary() {
    const t = this.peek();
    switch (t.type) {
      case 'TRUE':
      case 'FALSE':
        this.next();
        return { kind: 'lit', value: t.type === 'TRUE', line: t.line };
      case 'LPAREN': {
        this.next();
        const inner = this.parseExpr();
        this.expect('RPAREN');
        return inner;
      }
      case 'PREVIOUS': {
        this.next();
        this.expect('LPAREN');
        const ref = this.expect('IDENT').value;
        let init = null;
        if (this.peek().type === 'COMMA') {
          this.next();
          const lit = this.peek();
          if (lit.type !== 'TRUE' && lit.type !== 'FALSE') {
            throw new ParseError('previous 的初值只能是布尔字面量 true / false', lit.line);
          }
          this.next();
          init = lit.type === 'TRUE';
        }
        this.expect('RPAREN');
        return { kind: 'previous', name: ref, init, line: t.line };
      }
      case 'IDENT':
        this.next();
        return { kind: 'ref', name: t.value, line: t.line };
      default:
        throw new ParseError(`表达式中出现意外的 ${t.type} ${JSON.stringify(t.value)}`, t.line);
    }
  }
}

export function parse(source) {
  return new Parser(tokenize(source)).parseProgram();
}

// 收集表达式内的普通同拍引用（不含 previous 延迟引用）。
export function currentRefs(node, out = new Set()) {
  if (!node) return out;
  switch (node.kind) {
    case 'ref':
      out.add(node.name);
      break;
    case 'not':
      currentRefs(node.expr, out);
      break;
    case 'and':
    case 'or':
      currentRefs(node.left, out);
      currentRefs(node.right, out);
      break;
    case 'lit':
    case 'previous':
      break;
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
  return out;
}

// 收集表达式内的 previous(...) 延迟引用及其声明初值。
export function delayRefs(node, out = []) {
  if (!node) return out;
  switch (node.kind) {
    case 'previous':
      out.push({ name: node.name, init: node.init, line: node.line });
      break;
    case 'not':
      delayRefs(node.expr, out);
      break;
    case 'and':
    case 'or':
      delayRefs(node.left, out);
      delayRefs(node.right, out);
      break;
    case 'lit':
    case 'ref':
      break;
    default:
      throw new Error(`未知表达式节点 ${node.kind}`);
  }
  return out;
}
