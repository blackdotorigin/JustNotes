export type SyntaxTokenType =
  | "plain"
  | "comment"
  | "string"
  | "keyword"
  | "literal"
  | "type"
  | "function"
  | "number"
  | "operator"
  | "punctuation"
  | "property"
  | "decorator"
  | "tag";

export interface SyntaxToken {
  type: SyntaxTokenType;
  text: string;
}

type CanonicalLang =
  | "python"
  | "rust"
  | "javascript"
  | "java"
  | "sql"
  | "bash"
  | "json"
  | "go"
  | "cpp"
  | "html"
  | "css"
  | "yaml"
  | "toml"
  | "mermaid"
  | "csharp"
  | "kotlin"
  | "text";

const LANG_ALIASES: Record<string, CanonicalLang> = {
  py: "python",
  python: "python",
  python3: "python",
  rs: "rust",
  rust: "rust",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  ts: "javascript",
  tsx: "javascript",
  mts: "javascript",
  cts: "javascript",
  typescript: "javascript",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  kotlin: "kotlin",
  cs: "csharp",
  csharp: "csharp",
  "c#": "csharp",
  sql: "sql",
  postgres: "sql",
  postgresql: "sql",
  psql: "sql",
  mysql: "sql",
  sqlite: "sql",
  sh: "bash",
  bash: "bash",
  shell: "bash",
  zsh: "bash",
  fish: "bash",
  console: "bash",
  json: "json",
  jsonc: "json",
  go: "go",
  golang: "go",
  c: "cpp",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  "c++": "cpp",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "toml",
  mermaid: "mermaid",
  text: "text",
  txt: "text",
  plain: "text",
  plaintext: "text"
};

export function normalizeLanguage(language: string): CanonicalLang {
  const key = language.trim().toLowerCase().split(/[\s,{]/)[0];
  return LANG_ALIASES[key] ?? "text";
}

interface LangSpec {
  keywords: Set<string>;
  literals: Set<string>;
  types: Set<string>;
  lineComments: string[];
  blockComments: [string, string][];
  caseInsensitive?: boolean;
  allowBackticks?: boolean;
  allowTripleQuotes?: boolean;
  allowSingleQuotes?: boolean;
  allowHashAttributes?: boolean;
  allowDecorators?: boolean;
  allowPreprocessor?: boolean;
  allowRustLifetimes?: boolean;
  allowHtmlTags?: boolean;
  allowVariables?: boolean;
  cssMode?: boolean;
  jsonMode?: boolean;
  kvMode?: boolean;
}

const makeSet = (words: string): Set<string> =>
  new Set(words.trim().split(/\s+/).filter(Boolean));

const SPECS: Record<Exclude<CanonicalLang, "text">, LangSpec> = {
  python: {
    keywords: makeSet(
      "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"
    ),
    literals: makeSet("True False None self cls Ellipsis NotImplemented"),
    types: makeSet(
      "int float str bool bytes list dict set tuple frozenset object type range complex any callable Optional List Dict Set Tuple Union Any Callable Iterable Sequence Mapping"
    ),
    lineComments: ["#"],
    blockComments: [],
    allowTripleQuotes: true,
    allowSingleQuotes: true,
    allowDecorators: true
  },
  rust: {
    keywords: makeSet(
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct super trait type unsafe use where while"
    ),
    literals: makeSet("true false self Self Some None Ok Err"),
    types: makeSet(
      "bool char str i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 String Vec Option Result Box Rc Arc HashMap HashSet BTreeMap BTreeSet Cow Path PathBuf"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowSingleQuotes: true,
    allowHashAttributes: true,
    allowRustLifetimes: true
  },
  javascript: {
    keywords: makeSet(
      "as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of package private protected public readonly return set static switch throw try type typeof var void while with yield declare namespace abstract override satisfies keyof infer"
    ),
    literals: makeSet("true false null undefined NaN Infinity this super"),
    types: makeSet(
      "string number boolean bigint symbol object unknown never any void Array Map Set Promise Record Partial Required Readonly Pick Omit Date RegExp Error Function"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowBackticks: true,
    allowSingleQuotes: true,
    allowDecorators: true,
    allowHtmlTags: true
  },
  java: {
    keywords: makeSet(
      "abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public record return sealed static strictfp super switch synchronized this throw throws transient try var volatile while permits yield"
    ),
    literals: makeSet("true false null"),
    types: makeSet(
      "boolean byte char double float int long short void String Object Integer Long Double Float Boolean List Map Set ArrayList HashMap Optional Stream Exception"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowSingleQuotes: true,
    allowDecorators: true
  },
  kotlin: {
    keywords: makeSet(
      "as break class continue do else for fun if in interface is object package return super this throw try typealias val var when while by catch constructor data delegate enum expect external final finally get import infix init inline internal lateinit noinline open operator out override private protected public reified sealed set suspend tailrec vararg"
    ),
    literals: makeSet("true false null"),
    types: makeSet(
      "Any Unit Nothing Boolean Byte Short Int Long Float Double Char String List MutableList Map MutableMap Set MutableSet Array Pair Triple"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowTripleQuotes: true,
    allowSingleQuotes: true,
    allowDecorators: true
  },
  csharp: {
    keywords: makeSet(
      "abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly record ref return sealed sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using var virtual void volatile while yield"
    ),
    literals: makeSet("true false null"),
    types: makeSet(
      "bool byte char decimal double float int long object sbyte short string uint ulong ushort dynamic Task List Dictionary HashSet IEnumerable Action Func"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowSingleQuotes: true,
    allowPreprocessor: true
  },
  sql: {
    keywords: makeSet(
      "select from where insert into values update set delete create alter drop table index view trigger function procedure database schema as and or not is in like ilike between exists case when then else end join inner left right full outer cross on group by having order asc desc limit offset union all distinct primary key foreign references unique check default constraint returning with recursive cast coalesce count sum avg min max over partition begin commit rollback grant revoke truncate explain analyze using"
    ),
    literals: makeSet("true false null"),
    types: makeSet(
      "int integer bigint smallint serial bigserial text varchar char boolean bool date time timestamp timestamptz uuid json jsonb numeric decimal float double real bytea blob"
    ),
    lineComments: ["--", "#"],
    blockComments: [["/*", "*/"]],
    caseInsensitive: true,
    allowSingleQuotes: true
  },
  bash: {
    keywords: makeSet(
      "if then else elif fi for while until do done case esac in function select return exit break continue export local readonly unset declare typeset source shift trap eval exec alias"
    ),
    literals: makeSet("true false"),
    types: makeSet(
      "echo printf cd ls pwd cp mv rm mkdir rmdir cat grep sed awk find xargs curl wget git npm npx node cargo rustc python python3 docker sudo chmod chown tar zip unzip ssh scp test"
    ),
    lineComments: ["#"],
    blockComments: [],
    allowBackticks: true,
    allowSingleQuotes: true,
    allowVariables: true
  },
  json: {
    keywords: new Set<string>(),
    literals: makeSet("true false null"),
    types: new Set<string>(),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    jsonMode: true
  },
  go: {
    keywords: makeSet(
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"
    ),
    literals: makeSet("true false nil iota"),
    types: makeSet(
      "bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any comparable"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowBackticks: true,
    allowSingleQuotes: true
  },
  cpp: {
    keywords: makeSet(
      "alignas alignof auto break case catch class const consteval constexpr constinit const_cast continue decltype default delete do dynamic_cast else enum explicit export extern for friend goto if inline mutable namespace new noexcept operator private protected public register reinterpret_cast return sizeof static static_assert static_cast struct switch template this thread_local throw try typedef typeid typename union using virtual volatile while override final concept requires co_await co_return co_yield"
    ),
    literals: makeSet("true false nullptr NULL"),
    types: makeSet(
      "bool char char8_t char16_t char32_t double float int long short signed unsigned void wchar_t size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t string vector map unordered_map set optional unique_ptr shared_ptr pair tuple array span string_view"
    ),
    lineComments: ["//"],
    blockComments: [["/*", "*/"]],
    allowSingleQuotes: true,
    allowPreprocessor: true
  },
  html: {
    keywords: makeSet("DOCTYPE html"),
    literals: new Set<string>(),
    types: new Set<string>(),
    lineComments: [],
    blockComments: [["<!--", "-->"]],
    allowSingleQuotes: true,
    allowHtmlTags: true
  },
  css: {
    keywords: makeSet(
      "@media @import @keyframes @supports @layer @font-face @charset @container @property from to and or not only screen print all !important"
    ),
    literals: makeSet(
      "none auto inherit initial unset revert transparent currentColor flex grid block inline inline-block inline-flex relative absolute fixed sticky hidden visible scroll clip center start end stretch solid dashed dotted bold normal italic"
    ),
    types: makeSet("var calc min max clamp color-mix rgb rgba hsl hsla oklch env url linear-gradient radial-gradient repeat minmax"),
    lineComments: [],
    blockComments: [["/*", "*/"]],
    allowSingleQuotes: true,
    cssMode: true
  },
  yaml: {
    keywords: new Set<string>(),
    literals: makeSet("true false null yes no on off ~"),
    types: new Set<string>(),
    lineComments: ["#"],
    blockComments: [],
    allowSingleQuotes: true,
    kvMode: true
  },
  toml: {
    keywords: new Set<string>(),
    literals: makeSet("true false"),
    types: new Set<string>(),
    lineComments: ["#"],
    blockComments: [],
    allowSingleQuotes: true,
    kvMode: true
  },
  mermaid: {
    keywords: makeSet(
      "graph flowchart sequenceDiagram classDiagram stateDiagram stateDiagram-v2 erDiagram gantt pie gitGraph mindmap timeline xychart-beta subgraph end participant actor as activate deactivate loop alt else opt par note over left right of title section"
    ),
    literals: makeSet("TD TB BT RL LR"),
    types: new Set<string>(),
    lineComments: ["%%"],
    blockComments: [],
    allowSingleQuotes: true
  }
};

const TWO_OR_THREE_CHAR_OPS = new Set([
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "...",
  "..=",
  "==",
  "!=",
  "<=",
  ">=",
  "=>",
  "->",
  "::",
  "&&",
  "||",
  "??",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<",
  ">>",
  "++",
  "--",
  "**",
  "..",
  "<-",
  "<|"
]);

const SINGLE_CHAR_OPS = "+-*/%=!<>&|^~?:@";
const PUNCTUATION_CHARS = "()[]{},.;";

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function pushToken(tokens: SyntaxToken[], type: SyntaxTokenType, text: string): void {
  if (!text) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.type === type) {
    prev.text += text;
  } else {
    tokens.push({ type, text });
  }
}

function nextNonSpaceChar(code: string, from: number): string {
  for (let i = from; i < code.length; i++) {
    const ch = code[i];
    if (ch !== " " && ch !== "\t" && ch !== "\r") return ch;
  }
  return "";
}

function readQuotedString(
  code: string,
  start: number,
  quote: string,
  multiline: boolean
): number {
  let i = start + quote.length;
  while (i < code.length) {
    if (code[i] === "\\") {
      i += 2;
      continue;
    }
    if (code.startsWith(quote, i)) {
      return i + quote.length;
    }
    if (!multiline && code[i] === "\n") {
      return i;
    }
    i++;
  }
  return code.length;
}

function readNumber(code: string, start: number): number {
  let i = start;
  if (code[i] === "0" && i + 1 < code.length) {
    const next = code[i + 1].toLowerCase();
    if (next === "x") {
      i += 2;
      while (i < code.length && /[0-9a-fA-F_]/.test(code[i])) i++;
      return i;
    }
    if (next === "b") {
      i += 2;
      while (i < code.length && /[01_]/.test(code[i])) i++;
      return i;
    }
    if (next === "o") {
      i += 2;
      while (i < code.length && /[0-7_]/.test(code[i])) i++;
      return i;
    }
  }
  while (i < code.length && (isDigit(code[i]) || code[i] === "_")) i++;
  if (code[i] === "." && isDigit(code[i + 1] ?? "")) {
    i++;
    while (i < code.length && (isDigit(code[i]) || code[i] === "_")) i++;
  }
  if ((code[i] === "e" || code[i] === "E") && /[+\-0-9]/.test(code[i + 1] ?? "")) {
    i++;
    if (code[i] === "+" || code[i] === "-") i++;
    while (i < code.length && (isDigit(code[i]) || code[i] === "_")) i++;
  }
  // Numeric suffixes (e.g., 10u32, 3.14f64, 42n, 16px, 2rem, 100%)
  const suffixMatch = code.slice(i).match(/^(?:u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64|n|L|l|f|F|d|D|px|rem|em|vh|vw|dvh|dvw|ms|s|deg|fr|%)\b|^(?:%)/);
  if (suffixMatch) {
    i += suffixMatch[0].length;
  }
  return i;
}

export function tokenizeCode(code: string, language: string): SyntaxToken[] {
  if (!code) return [];
  const lang = normalizeLanguage(language);
  if (lang === "text") return [{ type: "plain", text: code }];

  const spec = SPECS[lang];
  const tokens: SyntaxToken[] = [];
  const len = code.length;
  let i = 0;

  while (i < len) {
    const ch = code[i];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      let end = i + 1;
      while (end < len && (code[end] === " " || code[end] === "\t" || code[end] === "\n" || code[end] === "\r")) {
        end++;
      }
      pushToken(tokens, "plain", code.slice(i, end));
      i = end;
      continue;
    }

    // Block comments
    let matchedBlock = false;
    for (const [open, close] of spec.blockComments) {
      if (code.startsWith(open, i)) {
        const closeIdx = code.indexOf(close, i + open.length);
        const end = closeIdx === -1 ? len : closeIdx + close.length;
        pushToken(tokens, "comment", code.slice(i, end));
        i = end;
        matchedBlock = true;
        break;
      }
    }
    if (matchedBlock) continue;

    // Rust attributes #[derive(...)] / #![allow(...)]
    if (spec.allowHashAttributes && ch === "#" && (code[i + 1] === "[" || (code[i + 1] === "!" && code[i + 2] === "["))) {
      let end = i + 1;
      let depth = 0;
      while (end < len) {
        if (code[end] === "[") depth++;
        else if (code[end] === "]") {
          depth--;
          if (depth === 0) {
            end++;
            break;
          }
        }
        end++;
      }
      pushToken(tokens, "decorator", code.slice(i, end));
      i = end;
      continue;
    }

    // C / C++ / C# preprocessor directives (#include, #define, etc.)
    if (spec.allowPreprocessor && ch === "#") {
      let end = i + 1;
      while (end < len && (code[end] === " " || code[end] === "\t")) end++;
      while (end < len && isIdentChar(code[end])) end++;
      pushToken(tokens, "decorator", code.slice(i, end));
      i = end;
      continue;
    }

    // Line comments
    let matchedLine = false;
    for (const prefix of spec.lineComments) {
      if (code.startsWith(prefix, i)) {
        // Avoid treating CSS hex colors like #0e2430 as comments (css has no lineComments anyway).
        // Avoid treating SQL negative numbers? `--` is always comment.
        const nl = code.indexOf("\n", i);
        const end = nl === -1 ? len : nl;
        pushToken(tokens, "comment", code.slice(i, end));
        i = end;
        matchedLine = true;
        break;
      }
    }
    if (matchedLine) continue;

    // Python / Java / Kotlin / JS / CSS decorators and at-rules (@decorator, @media)
    if ((spec.allowDecorators || spec.cssMode) && ch === "@" && isIdentStart(code[i + 1] ?? "")) {
      let end = i + 1;
      while (end < len && (isIdentChar(code[end]) || (spec.cssMode && code[end] === "-") || code[end] === ".")) {
        end++;
      }
      pushToken(tokens, "decorator", code.slice(i, end));
      i = end;
      continue;
    }

    // Bash / shell variables ($HOME, ${VAR}, $1)
    if (spec.allowVariables && ch === "$") {
      if (code[i + 1] === "{") {
        const close = code.indexOf("}", i + 2);
        const end = close === -1 ? len : close + 1;
        pushToken(tokens, "property", code.slice(i, end));
        i = end;
        continue;
      }
      if (/[A-Za-z0-9_?@*#!-]/.test(code[i + 1] ?? "")) {
        let end = i + 2;
        while (end < len && /[A-Za-z0-9_]/.test(code[end])) end++;
        pushToken(tokens, "property", code.slice(i, end));
        i = end;
        continue;
      }
    }

    // Rust raw strings r#"..."# / r"..."
    if (lang === "rust" && ch === "r" && (code[i + 1] === '"' || code[i + 1] === "#")) {
      let hashes = 0;
      let j = i + 1;
      while (j < len && code[j] === "#") {
        hashes++;
        j++;
      }
      if (code[j] === '"') {
        const closer = '"' + "#".repeat(hashes);
        const closeIdx = code.indexOf(closer, j + 1);
        const end = closeIdx === -1 ? len : closeIdx + closer.length;
        pushToken(tokens, "string", code.slice(i, end));
        i = end;
        continue;
      }
    }

    // Python string prefixes (f"...", r"...", b"...", u"...")
    if (
      lang === "python" &&
      /[fFrRbBuU]/.test(ch) &&
      (code[i + 1] === '"' ||
        code[i + 1] === "'" ||
        (/[fFrRbBuU]/.test(code[i + 1] ?? "") && (code[i + 2] === '"' || code[i + 2] === "'")))
    ) {
      let qPos = i + 1;
      if (/[fFrRbBuU]/.test(code[qPos])) qPos++;
      const quoteChar = code[qPos];
      const isTriple = code.startsWith(quoteChar.repeat(3), qPos);
      const quote = isTriple ? quoteChar.repeat(3) : quoteChar;
      const end = readQuotedString(code, qPos, quote, isTriple);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // Triple-quoted strings
    if (spec.allowTripleQuotes && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const quote = code.slice(i, i + 3);
      const end = readQuotedString(code, i, quote, true);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // Double-quoted strings
    if (ch === '"') {
      const end = readQuotedString(code, i, '"', false);
      const tokenText = code.slice(i, end);
      const after = nextNonSpaceChar(code, end);
      pushToken(tokens, spec.jsonMode && after === ":" ? "property" : "string", tokenText);
      i = end;
      continue;
    }

    // Single-quoted strings / Rust lifetimes
    if (spec.allowSingleQuotes && ch === "'") {
      if (spec.allowRustLifetimes && isIdentStart(code[i + 1] ?? "") && code[i + 2] !== "'") {
        let end = i + 2;
        while (end < len && isIdentChar(code[end])) end++;
        pushToken(tokens, "decorator", code.slice(i, end));
        i = end;
        continue;
      }
      const end = readQuotedString(code, i, "'", false);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // Backtick template strings
    if (spec.allowBackticks && ch === "`") {
      const end = readQuotedString(code, i, "`", true);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // CSS hex colors (#2d7a72)
    if (spec.cssMode && ch === "#" && /[0-9a-fA-F]/.test(code[i + 1] ?? "")) {
      let end = i + 1;
      while (end < len && /[0-9a-fA-F]/.test(code[end])) end++;
      pushToken(tokens, "number", code.slice(i, end));
      i = end;
      continue;
    }

    // HTML / XML / JSX tags: <div, </div, <Component
    if (spec.allowHtmlTags && ch === "<") {
      const isClosing = code[i + 1] === "/";
      const nameStart = isClosing ? i + 2 : i + 1;
      const nextCh = code[nameStart] ?? "";
      const isTagName = lang === "html" ? /[A-Za-z!]/.test(nextCh) : /[A-Za-z]/.test(nextCh);
      const prevChar = i > 0 ? code[i - 1] : "\n";
      const validBefore =
        lang === "html" ||
        isClosing ||
        /[\s(=,{[:;>?!&|]/.test(prevChar);
      if (isTagName && validBefore) {
        let nameEnd = nameStart + 1;
        while (nameEnd < len && /[A-Za-z0-9._:-]/.test(code[nameEnd])) nameEnd++;
        // For JS/TS, require JSX-like tail so comparisons like `a < b && c > d` stay operators.
        const looksLikeJsx =
          lang === "html" ||
          isClosing ||
          /^(?:\s*\/?>|\s+[A-Za-z_][A-Za-z0-9_:-]*=|\s+\{\.\.\.)/.test(code.slice(nameEnd));
        if (looksLikeJsx) {
          pushToken(tokens, "punctuation", code.slice(i, nameStart));
          const tagName = code.slice(nameStart, nameEnd);
          pushToken(tokens, "tag", tagName);
          i = nameEnd;
          continue;
        }
      }
    }

    // Numbers
    if (isDigit(ch) || (ch === "." && isDigit(code[i + 1] ?? ""))) {
      const end = readNumber(code, i);
      pushToken(tokens, "number", code.slice(i, end));
      i = end;
      continue;
    }

    // Identifiers, keywords, types, functions, properties
    if (isIdentStart(ch) || (spec.cssMode && ch === "-" && isIdentStart(code[i + 1] ?? ""))) {
      let end = i + 1;
      while (
        end < len &&
        (isIdentChar(code[end]) || ((spec.cssMode || spec.kvMode) && code[end] === "-"))
      ) {
        end++;
      }
      const word = code.slice(i, end);
      const lookup = spec.caseInsensitive ? word.toLowerCase() : word;
      const after = nextNonSpaceChar(code, end);

      if (spec.keywords.has(lookup)) {
        pushToken(tokens, "keyword", word);
      } else if (spec.literals.has(lookup)) {
        pushToken(tokens, "literal", word);
      } else if (spec.types.has(lookup)) {
        pushToken(tokens, "type", word);
      } else if ((spec.cssMode || spec.kvMode) && after === ":") {
        pushToken(tokens, "property", word);
      } else if (lang === "html" && after === "=") {
        pushToken(tokens, "property", word);
      } else if (after === "(") {
        pushToken(tokens, "function", word);
      } else if (
        /^[A-Z][A-Za-z0-9_]*$/.test(word) &&
        lang !== "bash" &&
        lang !== "sql" &&
        lang !== "html" &&
        lang !== "yaml" &&
        lang !== "toml" &&
        lang !== "mermaid"
      ) {
        pushToken(tokens, "type", word);
      } else if (lang === "rust" && code[end] === "!") {
        // Rust macros like println!, format!, vec!
        pushToken(tokens, "function", code.slice(i, end + 1));
        i = end + 1;
        continue;
      } else {
        pushToken(tokens, "plain", word);
      }
      i = end;
      continue;
    }

    // Multi-char operators
    const tri = code.slice(i, i + 3);
    if (TWO_OR_THREE_CHAR_OPS.has(tri)) {
      pushToken(tokens, "operator", tri);
      i += 3;
      continue;
    }
    const bi = code.slice(i, i + 2);
    if (TWO_OR_THREE_CHAR_OPS.has(bi)) {
      pushToken(tokens, "operator", bi);
      i += 2;
      continue;
    }

    // Single-char operators & punctuation
    if (SINGLE_CHAR_OPS.includes(ch)) {
      pushToken(tokens, "operator", ch);
      i++;
      continue;
    }
    if (PUNCTUATION_CHARS.includes(ch)) {
      pushToken(tokens, "punctuation", ch);
      i++;
      continue;
    }

    pushToken(tokens, "plain", ch);
    i++;
  }

  return tokens;
}
