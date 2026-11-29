// 规程词法分析：把源声明切成带行号的 token，供 parser 使用。
// 仅标准库，不接触任何真实设备。

const KEYWORDS = new Set([
  'plant', 'signal', 'branch', 'when',
  'and', 'or', 'not', 'true', 'false', 'previous',
]);

export class LexError extends Error {
  constructor(message, line) {
    super(`${message}（第 ${line} 行）`);
    this.name = 'LexError';
    this.line = line;
  }
}

export function tokenize(source) {
  const text = source.toString('utf8');
  const tokens = [];
  let line = 1;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\n') {
      tokens.push({ type: 'NEWLINE', value: ch, line });
      line += 1;
      i += 1;
      continue;
    }
    if (ch === '#' || (ch === '/' && text[i + 1] === '/')) {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '=') {
      tokens.push({ type: 'EQUALS', value: ch, line });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: ch, line });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ch, line });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ch, line });
      i += 1;
      continue;
    }

    const match = /[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (match && match.index === 0) {
      const word = match[0];
      i += word.length;
      if (KEYWORDS.has(word)) {
        tokens.push({ type: word.toUpperCase(), value: word, line });
      } else {
        tokens.push({ type: 'IDENT', value: word, line });
      }
      continue;
    }

    throw new LexError(`无法识别的字符 ${JSON.stringify(ch)}`, line);
  }

  tokens.push({ type: 'EOF', value: '', line });
  return tokens;
}
