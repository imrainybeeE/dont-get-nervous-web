import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import { parseSync } from "vite";

// Both parsers are already in web's locked Vite dependency tree. Keep values
// separate from selectors, comments, JavaScript identifiers and JSX text.
const exempt = new Set([
  "app/src/theme/tokens.css",
  "app/src/theme/primitives.css",
  "app/src/theme/themes.ts",
]);
const namedColors = new Set((
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood " +
  "cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray " +
  "darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
  "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue " +
  "firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew " +
  "hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
  "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
  "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid " +
  "mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream " +
  "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise " +
  "palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown " +
  "salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan " +
  "teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
).split(/\s+/));
const colorFunctions = new Set(["rgb", "rgba", "hsl", "hsla", "oklch", "oklab", "lab", "lch", "color"]);
const easings = new Set(["cubic-bezier", "linear", "steps"]);
const hex = /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i;
const number = /^[+-]?(?:\d*\.?\d+)(?:e[+-]?\d+)?([a-z%]*)$/i;
const spacing = /^(?:(?:margin|padding|inset)(?:-|$)|(?:row-|column-)?gap$|top$|right$|bottom$|left$)/;
const radius = /^border(?:-[a-z]+)*-radius$/;
const motion = /^(?:transition|animation)(?:-|$)/;
const shadows = /^(?:box|text)-shadow$/;
const colorProperty = /(?:color|^background(?:-|$)|^border(?:-|$)|^outline(?:-|$)|shadow|^fill$|^stroke$|^filter$|^caret$|^text-decoration(?:-|$)|^text-emphasis(?:-|$)|^column-rule(?:-|$)|^accent$|^flood-|^lighting-|^stop-)/;
const cssWide = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const normalize = name => name.startsWith("--") ? name : name.replace(/[A-Z]/g, c => "-" + c.toLowerCase()).replace(/^ms-/, "-ms-").replace(/^-(?:webkit|moz|ms|o)-/, "");

function propertyKind(name) {
  if (name.startsWith("--")) {
    for (const [prefix, kind] of [
      ["--font-", "font-family"], ["--space-", "spacing"], ["--radius-", "radius"],
      ["--text-", "font-size"], ["--leading-", "line-height"], ["--z-", "z-index"],
      ["--duration-", "motion"], ["--ease-", "motion"], ["--shadow-", "shadow"],
    ]) if (name.startsWith(prefix)) return kind;
    return "";
  }
  if (spacing.test(name)) return "spacing";
  if (radius.test(name)) return "radius";
  if (motion.test(name)) return "motion";
  if (shadows.test(name)) return "shadow";
  if (["font-family", "font-size", "line-height", "z-index", "filter"].includes(name)) return name;
  return "";
}

const prefixFor = {
  "font-family": "--font-", spacing: "--space-", radius: "--radius-",
  "font-size": "--text-", "line-height": "--leading-", "z-index": "--z-",
};

// Tokenize a declaration value, retaining offsets and function boundaries.
// Quoted strings and url() contents are opaque; var() names are not values.
function lex(value) {
  const pattern = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|#[\w-]+|[+-]?(?:\d*\.?\d+)(?:e[+-]?\d+)?(?:[a-z%]+)?|(?:--|-?[a-z_])[\w-]*|[^\s]/gi;
  return [...value.matchAll(pattern)].filter(m => !m[0].startsWith("/*"))
    .map(m => ({ text: m[0], at: m.index }));
}

function valueViolations(value, prop, emit, { globalString = false, jsNumber = false } = {}) {
  const kind = propertyKind(prop);
  const tokens = lex(value);
  const named = !globalString && (prop.startsWith("--") || colorProperty.test(prop));
  const prefix = prefixFor[kind];
  const report = (t, reason) => emit(t.at, reason);
  const raw = (t, reason) => report(t, reason + ": " + t.text);
  const colorReason = "raw colour";
  function walk(start, end, scope = "") {
    for (let i = start; i < end; i++) {
      const t = tokens[i];
      const word = t.text.toLowerCase();
      const next = tokens[i + 1];
      if (next?.text === "(" && /^[a-z-]+$/i.test(t.text)) {
        let j = i + 2;
        let depth = 1;
        for (; j < end; j++) {
          if (tokens[j].text === "(") depth++;
          if (tokens[j].text === ")" && --depth === 0) break;
        }
        // The loop counts nested parentheses, including plain calc groupings.
        if (word === "url") { i = j; continue; }
        if (word === "var") {
          const ref = tokens[i + 2];
          if (prefix && ref && !ref.text.startsWith(prefix)) raw(ref, "expected " + prefix + "* token");
          const comma = tokens[i + 3];
          if (comma?.text === ",") walk(i + 4, j, scope);
          i = j;
          continue;
        }
        if (colorFunctions.has(word)) raw(t, colorReason);
        if (kind === "motion" && easings.has(word)) raw(t, "raw easing");
        if (kind === "filter" && word === "drop-shadow") {
          walk(i + 2, j, "shadow");
          i = j;
          continue;
        }
        if (kind === "shadow" || scope === "shadow") raw(t, "raw shadow");
        if (kind === "font-family") raw(t, "raw font family");
        // Color functions are themselves a violation; their numeric channels
        // are not spacing or typography values.
        if (!colorFunctions.has(word) && !easings.has(word)) walk(i + 2, j, word);
        i = j;
        continue;
      }
      if (hex.test(t.text) || (named && namedColors.has(word))) raw(t, colorReason);
      if (globalString || /^[,()/]$/.test(word)) continue;
      const match = number.exec(word);
      const unit = match?.[1]?.toLowerCase();
      const numeric = match ? Number(word.slice(0, word.length - unit.length)) : NaN;
      if (kind === "motion" && match && (unit === "ms" || unit === "s" || (jsNumber && !unit))) raw(t, "raw duration");
      if (kind === "spacing" && match && (unit === "px" || unit === "rem" || (jsNumber && !unit))) {
        if (!(numeric === 0 && !unit) && !((unit === "px" || (jsNumber && !unit)) && (numeric === 1 || numeric === 2))) raw(t, "raw spacing");
      }
      if (kind === "radius" && match && !((numeric === 0 && !unit) || (numeric === 50 && unit === "%"))) raw(t, "raw border radius");
      if ((kind === "font-size" || kind === "line-height") && match && (unit || !scope || jsNumber)) raw(t, "raw " + kind);
      if (kind === "z-index" && match && numeric !== 0 && numeric !== -1) raw(t, "raw z-index");
      if (kind === "font-family" && word !== "inherit") raw(t, "raw font family");
      if ((kind === "shadow" || scope === "shadow") && word !== "none" && !cssWide.has(word)) raw(t, "raw shadow");
    }
  }
  walk(0, tokens.length);
}

function scanCss(source, base, emit, template = false) {
  let root;
  let shift = 0;
  try {
    root = postcss.parse(source);
  } catch (error) {
    if (!template) throw error;
    // css tagged templates may consist solely of declarations.
    root = postcss.parse("x{" + source + "}");
    shift = 2;
  }
  root.walkDecls(decl => {
    const start = decl.source.start.offset + decl.prop.length + decl.raws.between.length;
    const value = decl.raws.value?.raw ?? decl.value;
    valueViolations(value, normalize(decl.prop), (at, reason) => emit(base + start - shift + at, reason));
  });
}

function scanScript(source, file, emit) {
  const parsed = parseSync(file, source);
  if (parsed.errors.length) throw new Error(JSON.stringify(parsed.errors));
  const nameOf = node => node?.type === "Identifier" || node?.type === "JSXIdentifier" ? node.name
    : node?.type === "Literal" && typeof node.value === "string" ? node.value : "";
  const stringValue = (node, prop, globalString = false) => {
    if (node.type === "Literal" && typeof node.value === "string") {
      const raw = source.slice(node.start + 1, node.end - 1);
      valueViolations(raw, prop, (at, reason) => emit(node.start + 1 + at, reason), { globalString });
    } else if (node.type === "TemplateLiteral") {
      for (const part of node.quasis) {
        valueViolations(part.value.raw, prop, (at, reason) => emit(part.start + 1 + at, reason), { globalString });
      }
    }
  };
  function styleValue(node, prop) {
    if (!node) return;
    if (node.type === "Literal" && typeof node.value === "number" ||
        node.type === "UnaryExpression" && ["+", "-"].includes(node.operator) && typeof node.argument.value === "number") {
      valueViolations(source.slice(node.start, node.end), prop, (at, reason) => emit(node.start + at, reason), { jsNumber: true });
    } else if (node.type === "Literal" || node.type === "TemplateLiteral") {
      stringValue(node, prop);
    } else if (node.type === "ConditionalExpression") {
      styleValue(node.consequent, prop);
      styleValue(node.alternate, prop);
    } else if (node.type === "LogicalExpression") {
      styleValue(node.left, prop);
      styleValue(node.right, prop);
    } else if (node.type === "ArrayExpression") {
      node.elements.forEach(element => styleValue(element, prop));
    } else if (["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "JSXExpressionContainer"].includes(node.type)) {
      styleValue(node.expression, prop);
    }
  }
  const styleProperty = name => {
    const prop = normalize(name);
    return propertyKind(prop) || prop.startsWith("--") || colorProperty.test(prop) ? prop : "";
  };
  function visit(node, parent) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(child => visit(child, parent)); return; }
    if (node.type === "TaggedTemplateExpression" && nameOf(node.tag) === "css") {
      const template = node.quasi;
      // Keep the original offsets; interpolation expressions are visited as JS.
      const chars = source.slice(template.start + 1, template.end - 1).split("");
      for (const expression of template.expressions) {
        for (let i = expression.start - 2; i <= expression.end; i++) {
          const at = i - template.start - 1;
          if (at >= 0 && at < chars.length && !/[\r\n]/.test(chars[at])) chars[at] = " ";
        }
        visit(expression, template);
      }
      scanCss(chars.join(""), template.start + 1, emit, true);
      return;
    }
    if (node.type === "Property" && parent?.type === "ObjectExpression" && !node.shorthand) {
      const prop = styleProperty(nameOf(node.key));
      if (prop) styleValue(node.value, prop);
    }
    if (node.type === "JSXAttribute") {
      const prop = styleProperty(nameOf(node.name));
      if (prop) styleValue(node.value, prop);
    }
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression" &&
        node.left.object.type === "MemberExpression" && nameOf(node.left.object.property) === "style") {
      const prop = styleProperty(nameOf(node.left.property));
      if (prop) styleValue(node.right, prop);
    }
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && nameOf(node.callee.property) === "setProperty") {
      const prop = styleProperty(nameOf(node.arguments[0]));
      if (prop) styleValue(node.arguments[1], prop);
    }
    if (node.type === "Literal" || node.type === "TemplateLiteral") stringValue(node, "", true);
    for (const value of Object.values(node)) if (value && typeof value === "object") visit(value, node);
  }
  visit(parsed.program, null);
}

function scan(file, source) {
  const found = new Map();
  const emit = (at, reason) => {
    const before = source.slice(0, at);
    const line = before.split("\n").length;
    const column = at - before.lastIndexOf("\n");
    found.set(at + ":" + reason, { line, column, reason, at });
  };
  if (file.endsWith(".css")) scanCss(source, 0, emit);
  else scanScript(source, file, emit);
  return [...found.values()].sort((a, b) => a.at - b.at || a.reason.localeCompare(b.reason));
}

function* files(root) {
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile() && /\.(?:css|ts|tsx)$/.test(entry.name)) yield path;
  }
}

export function checkTokens(args, report = console.log, reportError = console.error) {
  const write = args.includes("--write-allowlist");
  const rootIndex = args.indexOf("--root");
  const root = rootIndex < 0 ? fileURLToPath(new URL("../../", import.meta.url)) : resolve(args[rootIndex + 1]);
  const allowlistPath = join(root, "app/scripts/token-allowlist.json");
  const counts = {};
  let total = 0;
  for (const path of files(join(root, "app/src"))) {
    const file = relative(root, path).split(sep).join("/");
    if (exempt.has(file)) continue;
    const violations = scan(file, readFileSync(path, "utf8"));
    if (!violations.length) continue;
    counts[file] = violations.length;
    total += violations.length;
    for (const { line, column, reason } of violations) report(file + ":" + line + ":" + column + ": " + reason);
  }
  if (write) {
    writeFileSync(allowlistPath, JSON.stringify(counts, null, 2) + "\n");
    report("Wrote allowlist: " + Object.keys(counts).length + " files, " + total + " violations.");
    return 0;
  }
  const allowed = JSON.parse(readFileSync(allowlistPath, "utf8"));
  if (!allowed || typeof allowed !== "object" || Array.isArray(allowed) ||
      Object.values(allowed).some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error("Invalid token allowlist");
  let regressions = 0;
  let stale = 0;
  for (const file of new Set([...Object.keys(counts), ...Object.keys(allowed)])) {
    const actual = counts[file] ?? 0;
    const limit = allowed[file] ?? 0;
    if (actual > limit) {
      regressions++;
      reportError(file + ": " + actual + " violations exceeds allowance " + limit);
    } else if (actual < limit) {
      stale++;
      reportError(file + ": lower allowance from " + limit + " to " + actual + (actual === 0 ? " (remove entry)" : ""));
    }
  }
  // A stale allowance would let fixed violations creep back in. Require the
  // lower count in the same change; never rewrite the baseline during checks.
  report("Token check: " + Object.keys(counts).length + " files, " + total + " violations; " +
    regressions + " over allowance, " + stale + " stale allowances.");
  return regressions || stale ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = checkTokens(process.argv.slice(2)); } catch (error) {
    console.error("Token check failed:", error.message);
    process.exitCode = 1;
  }
}
