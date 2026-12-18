/** Tokenizador leve para colorir o editor sem dependência externa. */

export type TokenKind =
  | 'comment'
  | 'string'
  | 'keyword'
  | 'number'
  | 'property'
  | 'tag'
  | 'heading'
  | 'meta';

export interface Token {
  text: string;
  kind?: TokenKind;
}

export type LanguageFamily =
  | 'ts'
  | 'json'
  | 'css'
  | 'html'
  | 'md'
  | 'py'
  | 'rust'
  | 'sql'
  | 'shell'
  | 'yaml'
  | 'text';

export function familyForPath(path: string): LanguageFamily {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, LanguageFamily> = {
    ts: 'ts',
    tsx: 'ts',
    js: 'ts',
    jsx: 'ts',
    mjs: 'ts',
    cjs: 'ts',
    json: 'json',
    css: 'css',
    html: 'html',
    htm: 'html',
    md: 'md',
    markdown: 'md',
    py: 'py',
    rs: 'rust',
    sql: 'sql',
    sh: 'shell',
    bash: 'shell',
    yml: 'yaml',
    yaml: 'yaml',
  };
  return map[extension] ?? 'text';
}

interface Rule {
  pattern: string;
  kind: TokenKind;
}

const TS_KEYWORDS =
  'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|import|from|export|default|async|await|type|interface|class|extends|new|throw|try|catch|finally|of|in|as|implements|readonly|public|private|protected|static|void|enum|namespace|declare|satisfies|keyof|typeof|instanceof|delete|yield|super|this';

const PY_KEYWORDS =
  'def|class|import|from|return|if|elif|else|for|while|in|not|and|or|try|except|finally|with|as|lambda|yield|pass|raise|True|False|None|async|await|global|nonlocal|assert|del|break|continue|is';

const RUST_KEYWORDS =
  'fn|let|mut|pub|use|mod|struct|enum|impl|trait|for|while|loop|if|else|match|return|async|await|move|where|self|Self|super|crate|const|static|type|ref|in|as|dyn|unsafe|extern|true|false|break|continue|enum';

const SQL_KEYWORDS =
  'SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|VIEW|TRIGGER|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|ON|GROUP|BY|ORDER|LIMIT|OFFSET|AND|OR|NOT|NULL|PRIMARY|KEY|FOREIGN|REFERENCES|ALTER|DROP|BEGIN|COMMIT|ROLLBACK|AS|DISTINCT|HAVING|UNION|ALL|CASE|WHEN|THEN|ELSE|END|WITH|PRAGMA|EXPLAIN|VACUUM';

function rulesFor(family: LanguageFamily): Rule[] {
  switch (family) {
    case 'ts':
      return [
        { pattern: '/\\*[\\s\\S]*?\\*/', kind: 'comment' },
        { pattern: '//[^\\n]*', kind: 'comment' },
        { pattern: '`(?:[^`\\\\]|\\\\.)*`', kind: 'string' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: "'(?:[^'\\\\\\n]|\\\\.)*'", kind: 'string' },
        { pattern: `\\b(?:${TS_KEYWORDS})\\b`, kind: 'keyword' },
        { pattern: '\\b(?:true|false|null|undefined)\\b', kind: 'keyword' },
        { pattern: '\\b\\d[\\d_]*(?:\\.\\d+)?\\b', kind: 'number' },
      ];
    case 'json':
      return [
        { pattern: '"(?:[^"\\\\]|\\\\.)*"(?=\\s*:)', kind: 'property' },
        { pattern: '"(?:[^"\\\\]|\\\\.)*"', kind: 'string' },
        { pattern: '\\b(?:true|false|null)\\b', kind: 'keyword' },
        { pattern: '-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b', kind: 'number' },
      ];
    case 'css':
      return [
        { pattern: '/\\*[\\s\\S]*?\\*/', kind: 'comment' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: '@[\\w-]+', kind: 'meta' },
        { pattern: '[-a-zA-Z]+(?=\\s*:)', kind: 'property' },
        { pattern: '#[0-9a-fA-F]{3,8}\\b', kind: 'number' },
        { pattern: '\\b\\d+(?:\\.\\d+)?(?:px|rem|em|%|vh|vw|ms|s|fr)?\\b', kind: 'number' },
        { pattern: '[.#][\\w-]+', kind: 'tag' },
      ];
    case 'html':
      return [
        { pattern: '<!--[\\s\\S]*?-->', kind: 'comment' },
        { pattern: '<!doctype[^>]*>', kind: 'meta' },
        { pattern: '</?[a-zA-Z][\\w-]*', kind: 'tag' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: "[\\w-]+(?==)", kind: 'property' },
      ];
    case 'md':
      return [
        { pattern: '^#{1,6}[^\\n]*', kind: 'heading' },
        { pattern: '^```[^\\n]*', kind: 'meta' },
        { pattern: '`[^`\\n]+`', kind: 'string' },
        { pattern: '\\*\\*[^*\\n]+\\*\\*', kind: 'keyword' },
        { pattern: '\\[[^\\]\\n]+\\]\\([^)\\n]+\\)', kind: 'property' },
        { pattern: '^>[^\\n]*', kind: 'comment' },
      ];
    case 'py':
      return [
        { pattern: '"""[\\s\\S]*?"""', kind: 'string' },
        { pattern: "'''[\\s\\S]*?'''", kind: 'string' },
        { pattern: '#[^\\n]*', kind: 'comment' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: "'(?:[^'\\\\\\n]|\\\\.)*'", kind: 'string' },
        { pattern: `\\b(?:${PY_KEYWORDS})\\b`, kind: 'keyword' },
        { pattern: '\\b\\d+(?:\\.\\d+)?\\b', kind: 'number' },
        { pattern: '@[\\w.]+', kind: 'meta' },
      ];
    case 'rust':
      return [
        { pattern: '//[^\\n]*', kind: 'comment' },
        { pattern: '/\\*[\\s\\S]*?\\*/', kind: 'comment' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: `\\b(?:${RUST_KEYWORDS})\\b`, kind: 'keyword' },
        { pattern: '\\b\\d[\\d_]*(?:\\.\\d+)?\\b', kind: 'number' },
        { pattern: "'[a-zA-Z_]\\w*", kind: 'meta' },
      ];
    case 'sql':
      return [
        { pattern: '--[^\\n]*', kind: 'comment' },
        { pattern: '/\\*[\\s\\S]*?\\*/', kind: 'comment' },
        { pattern: "'(?:[^'\\\\\\n]|\\\\.)*'", kind: 'string' },
        { pattern: `\\b(?:${SQL_KEYWORDS})\\b`, kind: 'keyword' },
        { pattern: '\\b\\d+(?:\\.\\d+)?\\b', kind: 'number' },
      ];
    case 'shell':
      return [
        { pattern: '#[^\\n]*', kind: 'comment' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: "'(?:[^'\\\\\\n]|\\\\.)*'", kind: 'string' },
        { pattern: '\\$\\w+|\\$\\{[^}]+\\}', kind: 'property' },
        { pattern: '\\b(?:if|then|else|fi|for|in|do|done|while|case|esac|function|return|export|local)\\b', kind: 'keyword' },
      ];
    case 'yaml':
      return [
        { pattern: '#[^\\n]*', kind: 'comment' },
        { pattern: '"(?:[^"\\\\\\n]|\\\\.)*"', kind: 'string' },
        { pattern: "'(?:[^'\\\\\\n]|\\\\.)*'", kind: 'string' },
        { pattern: '^[\\w.-]+(?=\\s*:)', kind: 'property' },
        { pattern: '\\b(?:true|false|null|yes|no)\\b', kind: 'keyword' },
        { pattern: '\\b\\d+(?:\\.\\d+)?\\b', kind: 'number' },
      ];
    default:
      return [];
  }
}

/** Divide o código em tokens com um tipo semântico (ou texto puro). */
export function tokenize(code: string, family: LanguageFamily): Token[] {
  const rules = rulesFor(family);
  if (rules.length === 0 || !code) return [{ text: code }];

  const master = new RegExp(rules.map((rule) => `(${rule.pattern})`).join('|'), 'gm');
  const tokens: Token[] = [];
  let last = 0;

  for (const match of code.matchAll(master)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: code.slice(last, index) });
    const groupIndex = match.slice(1).findIndex((value) => value !== undefined);
    tokens.push({ text: match[0], kind: rules[groupIndex]?.kind });
    last = index + match[0].length;
  }
  if (last < code.length) tokens.push({ text: code.slice(last) });
  return tokens;
}
