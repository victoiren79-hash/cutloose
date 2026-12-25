import ts from "typescript";
import { countLoc, type ShimFile } from "@cutloose/core";

export interface StaticScanResult {
  files: { path: string; loc: number; bytes: number }[];
  totalLoc: number;
  totalBytes: number;
  imports: { specifier: string; relative: boolean; typeOnly: boolean; file: string; line: number }[];
  violations: string[];
  exports: string[];
  notes: string[];
  syntaxErrors: string[];
}

const FORBIDDEN_GLOBALS = new Map<string, string>([
  ["process", "uses process/global state"],
  ["globalThis", "uses globalThis"],
  ["global", "uses global object"],
  ["window", "uses window"],
  ["self", "uses self"],
  ["fetch", "uses fetch"],
  ["XMLHttpRequest", "uses XMLHttpRequest"],
  ["WebSocket", "uses WebSocket"],
  ["setTimeout", "uses timers"],
  ["setInterval", "uses timers"],
  ["setImmediate", "uses timers"],
  ["clearTimeout", "uses timers"],
  ["clearInterval", "uses timers"],
  ["clearImmediate", "uses timers"],
  ["require", "uses require"],
  ["module", "uses CommonJS module object"],
  ["exports", "uses CommonJS exports object"],
  ["__dirname", "uses __dirname"],
  ["__filename", "uses __filename"],
  ["WebAssembly", "uses WebAssembly"],
  ["performance", "uses performance timing"],
  ["crypto", "uses crypto"],
  ["Deno", "uses Deno globals"],
  ["Bun", "uses Bun globals"],
]);

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(ts|mts|cts)$/.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function isRelative(spec: string): boolean {
  return spec.startsWith("./") || spec.startsWith("../");
}

function propChain(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const base = propChain(node.expression);
    return base ? `${base}.${node.name.text}` : null;
  }
  return null;
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(Math.max(0, node.getStart(sf))).line + 1;
}

/** Static constraint scan for candidate shim files (Gate G3, static half). */
export function scanCandidateStatic(files: ShimFile[]): StaticScanResult {
  const violations: string[] = [];
  const notes: string[] = [];
  const syntaxErrors: string[] = [];
  const exports = new Set<string>();
  const imports: StaticScanResult["imports"] = [];
  const fileInfo: StaticScanResult["files"] = [];
  const knownPaths = new Set(files.map((f) => f.path.replace(/\\/g, "/")));

  const addViolation = (file: string, line: number, detail: string): void => {
    const msg = `${file}:${line}: ${detail}`;
    if (!violations.includes(msg)) violations.push(msg);
  };

  for (const file of files) {
    const path = file.path.replace(/\\/g, "/");
    const loc = countLoc(file.content);
    fileInfo.push({ path, loc, bytes: Buffer.byteLength(file.content, "utf8") });

    if (path.endsWith(".json")) continue;

    const sf = ts.createSourceFile(path, file.content, ts.ScriptTarget.Latest, true, scriptKind(path));
    // Syntax diagnostics via a quick transpile check (parse-level only).
    const parsed = ts.transpileModule(file.content, {
      fileName: path,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, allowJs: true },
    });
    for (const d of parsed.diagnostics ?? []) {
      if (d.category === ts.DiagnosticCategory.Error) {
        syntaxErrors.push(`${path}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
      }
    }

    function recordExport(name: string): void {
      exports.add(name);
    }

    function visit(node: ts.Node): void {
      // ---- module syntax ----
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        const typeOnly = Boolean(node.importClause?.isTypeOnly);
        imports.push({ specifier: spec, relative: isRelative(spec), typeOnly, file: path, line: lineOf(sf, node) });
        if (!isRelative(spec) && !typeOnly) {
          addViolation(path, lineOf(sf, node), `non-relative import "${spec}" is forbidden (zero dependencies)`);
        }
        if (isRelative(spec) && !typeOnly) {
          // Relative imports must resolve to another candidate shim file.
          const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
          const candidates = [...knownPaths].map((p) => p.replace(/\.(ts|tsx|mts|cts|js|mjs|cjs)$/, ""));
          const joined = normalizeJoin(dir, spec);
          if (!candidates.includes(joined)) {
            addViolation(path, lineOf(sf, node), `relative import "${spec}" does not resolve to a candidate shim file`);
          }
        }
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        const typeOnly = Boolean((node as { isTypeOnly?: boolean }).isTypeOnly);
        imports.push({ specifier: spec, relative: isRelative(spec), typeOnly, file: path, line: lineOf(sf, node) });
        if (!isRelative(spec) && !typeOnly) {
          addViolation(path, lineOf(sf, node), `re-export from "${spec}" is forbidden`);
        }
      }

      // ---- declared exports ----
      if (ts.isExportAssignment(node)) recordExport("default");
      if (ts.isExportDeclaration(node) && !node.moduleSpecifier) {
        const clause = node.exportClause;
        if (clause && ts.isNamedExports(clause)) {
          for (const el of clause.elements) recordExport(el.name.text);
        }
      }
      const mods = (node as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
      if (mods && mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (ts.isFunctionDeclaration(node) && node.name) recordExport(node.name.text);
        else if (ts.isClassDeclaration(node) && node.name) recordExport(node.name.text);
        else if (ts.isVariableStatement(node)) {
          for (const decl of node.declarationList.declarations) {
            if (ts.isIdentifier(decl.name)) {
              if (mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) recordExport("default");
              else recordExport(decl.name.text);
            }
          }
        }
      }
      if (mods && mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
        if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) recordExport("default");
      }

      // ---- calls ----
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee)) {
          if (callee.text === "require") {
            const arg = node.arguments[0];
            if (arg && ts.isStringLiteral(arg)) {
              imports.push({ specifier: arg.text, relative: isRelative(arg.text), typeOnly: false, file: path, line: lineOf(sf, node) });
              addViolation(path, lineOf(sf, node), `require("${arg.text}") is forbidden (zero dependencies)`);
            } else {
              addViolation(path, lineOf(sf, node), "dynamic require() is forbidden");
            }
          }
          if (callee.text === "eval") addViolation(path, lineOf(sf, node), "eval() is forbidden");
          if (callee.text === "Function") addViolation(path, lineOf(sf, node), "Function constructor is forbidden");
        }
        if (callee.kind === ts.SyntaxKind.ImportKeyword) {
          addViolation(path, lineOf(sf, node), "dynamic import() is forbidden in candidates");
        }
        const chain = propChain(callee);
        if (chain === "Math.random") addViolation(path, lineOf(sf, node), "Math.random() is forbidden (nondeterministic)");
        if (chain === "Date.now") addViolation(path, lineOf(sf, node), "Date.now() is forbidden (nondeterministic)");
        if (chain === "performance.now") addViolation(path, lineOf(sf, node), "performance.now() is forbidden");
        if (chain && (chain === "Object.prototype.hasOwnProperty.call" || chain.startsWith("Reflect."))) {
          // safe, read-only reflection helpers
        }
      }

      if (ts.isNewExpression(node)) {
        if (ts.isIdentifier(node.expression)) {
          if (node.expression.text === "Function") addViolation(path, lineOf(sf, node), "new Function() is forbidden");
          if (node.expression.text === "Date") addViolation(path, lineOf(sf, node), "Date is forbidden (nondeterministic/environment-dependent)");
        }
      }

      if (ts.isPropertyAccessExpression(node)) {
        const chain = propChain(node);
        if (chain === "Math.random") addViolation(path, lineOf(sf, node), "Math.random is forbidden");
        // Prototype pollution / global mutation via assignment targets.
        const parent = node.parent;
        if (parent && ts.isBinaryExpression(parent) && parent.left === node && isAssign(parent.operatorToken)) {
          const lc = propChain(parent.left);
          if (lc && /^(Object|Array|String|Number|Boolean|RegExp|Function|Map|Set|Symbol)\.prototype(\.|$)/.test(lc)) {
            addViolation(path, lineOf(sf, node), `mutating built-in prototype via assignment is forbidden (${lc})`);
          }
          if (lc && (lc.startsWith("globalThis.") || lc.startsWith("global."))) addViolation(path, lineOf(sf, node), "global mutation is forbidden");
        }
      }

      if (ts.isIdentifier(node)) {
        const text = node.text;
        const reason = FORBIDDEN_GLOBALS.get(text);
        if (reason) {
          const parent = node.parent;
          // Ignore property names, type positions, declarations and imports.
          const isName =
            (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isVariableDeclaration(parent) && parent.name === node) ||
            (ts.isFunctionDeclaration(parent) && parent.name === node) ||
            (ts.isClassDeclaration(parent) && parent.name === node) ||
            (ts.isParameter(parent) && parent.name === node) ||
            ts.isImportSpecifier(parent) ||
            ts.isImportClause(parent) ||
            ts.isNamespaceImport(parent) ||
            ts.isExportSpecifier(parent) ||
            (ts.isPropertyAccessExpression(parent) && parent.expression === node && false);
          const inType = isInTypeNode(node);
          if (!isName && !inType) addViolation(path, lineOf(sf, node), reason);
        }
        if (text === "Date") {
          // Reading Date as a value (e.g. Date.parse) is still nondeterministic.
          const parent = node.parent;
          const isName =
            (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isVariableDeclaration(parent) && parent.name === node) ||
            (ts.isParameter(parent) && parent.name === node) ||
            ts.isImportSpecifier(parent) ||
            (ts.isNewExpression(parent) && parent.expression === node);
          const inType = isInTypeNode(node);
          if (!isName && !inType) addViolation(path, lineOf(sf, node), "Date is forbidden (nondeterministic/environment-dependent)");
        }
        if (text === "console") {
          const parent = node.parent;
          if (!(ts.isPropertyAccessExpression(parent) && parent.name === node)) addViolation(path, lineOf(sf, node), "console usage is forbidden (pollutes oracle output)");
        }
        if (text === "import" && node.parent && ts.isMetaProperty(node.parent)) {
          addViolation(path, lineOf(sf, node), "import.meta is forbidden");
        }
      }

      ts.forEachChild(node, visit);
    }
    visit(sf);
  }

  const totalLoc = fileInfo.reduce((a, f) => a + f.loc, 0);
  const totalBytes = fileInfo.reduce((a, f) => a + f.bytes, 0);
  return { files: fileInfo, totalLoc, totalBytes, imports, violations, exports: [...exports], notes, syntaxErrors };
}

function isAssign(tok: ts.BinaryOperatorToken | ts.SyntaxKind): boolean {
  const k = typeof tok === "number" ? tok : tok.kind;
  return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
}

function isInTypeNode(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isTypeReferenceNode(cur) || ts.isTypeAliasDeclaration(cur) || ts.isInterfaceDeclaration(cur) || ts.isTypeLiteralNode(cur) || ts.isTypeQueryNode(cur)) return true;
    if (ts.isStatement(cur) || (ts.isExpression(cur) && !ts.isIdentifier(cur))) break;
    cur = cur.parent;
  }
  return false;
}

function normalizeJoin(dir: string, spec: string): string {
  const base = dir ? dir.split("/") : [];
  const parts = [...base, ...spec.split("/")];
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/").replace(/\.(ts|tsx|mts|cts|js|mjs|cjs)$/, "");
}
