import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { UsageSite } from "@cutloose/core";

export interface SymbolUsage {
  styles: Set<"default" | "named" | "namespace" | "require">;
  callsites: number;
  callee: boolean;
}

export interface PackageUsage {
  pkg: string;
  sites: UsageSite[];
  symbols: Map<string, SymbolUsage>;
  callsites: number;
  dynamicAccess: { file: string; line: number; detail: string }[];
}

interface Binding {
  pkg: string;
  kind: "default" | "namespace" | "named";
  symbol: string;
  style: "default" | "named" | "namespace" | "require";
}

type DynamicAccess = { file: string; line: number; detail: string };

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(ts|mts|cts)$/.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const nb = clause.namedBindings;
  if (!nb || !ts.isNamedImports(nb)) return false;
  return nb.elements.length > 0 && nb.elements.every((e) => e.isTypeOnly);
}

/** Analyze repository sources for static usage of the given target packages. */
export function analyzeUsage(repoPath: string, targets: Set<string>, files: string[]): Map<string, PackageUsage> {
  const result = new Map<string, PackageUsage>();
  for (const pkg of targets) {
    result.set(pkg, { pkg, sites: [], symbols: new Map(), callsites: 0, dynamicAccess: [] });
  }

  for (const relFile of files) {
    if (relFile.endsWith(".d.ts")) continue;
    let text: string;
    try {
      text = readFileSync(join(repoPath, relFile), "utf8");
    } catch {
      continue;
    }
    if (!text) continue;
    let sf: ts.SourceFile;
    try {
      sf = ts.createSourceFile(relFile, text, ts.ScriptTarget.Latest, true, scriptKind(relFile));
    } catch {
      continue;
    }
    analyzeFile(relFile, sf, targets, result);
  }
  return result;
}

function analyzeFile(
  relFile: string,
  sf: ts.SourceFile,
  targets: Set<string>,
  result: Map<string, PackageUsage>,
): void {
  const bindings = new Map<string, Binding>();
  const handled = new WeakSet<ts.Node>();

  const loc = (node: ts.Node): { line: number; column: number } => {
    const lc = sf.getLineAndCharacterOfPosition(Math.max(0, node.getStart(sf)));
    return { line: lc.line + 1, column: lc.character + 1 };
  };

  const usage = (pkg: string): PackageUsage => result.get(pkg)!;

  const addDynamic = (pkg: string, node: ts.Node, detail: string): void => {
    const { line } = loc(node);
    const u = usage(pkg);
    const entry: DynamicAccess = { file: relFile, line, detail };
    const dup = u.dynamicAccess.some((d) => d.file === relFile && d.line === line && d.detail === detail);
    if (!dup) u.dynamicAccess.push(entry);
  };

  const addUsage = (
    pkg: string,
    symbol: string,
    style: Binding["style"],
    node: ts.Node,
    opts: { site?: boolean; callee?: boolean; importedSymbols?: string[]; countCallsite?: boolean } = {},
  ): void => {
    const u = usage(pkg);
    const { line, column } = loc(node);
    let sym = u.symbols.get(symbol);
    if (!sym) {
      sym = { styles: new Set(), callsites: 0, callee: false };
      u.symbols.set(symbol, sym);
    }
    sym.styles.add(style);
    if (opts.countCallsite !== false) {
      sym.callsites += 1;
      u.callsites += 1;
    }
    if (opts.callee) sym.callee = true;
    if (opts.site) {
      const already = u.sites.some((s) => s.file === relFile && s.line === line && s.column === column);
      if (!already) {
        u.sites.push({
          file: relFile,
          line,
          column,
          importStyle: style,
          importedSymbols: opts.importedSymbols ?? [symbol],
          dynamic: false,
        });
      }
    }
  };

  const addSymbolFor = (binding: Binding, node: ts.Node, opts: { callee?: boolean; propertyName?: string } = {}): void => {
    const style = binding.style;
    if (binding.kind === "namespace") {
      if (opts.propertyName) addUsage(binding.pkg, opts.propertyName, style, node, { callee: opts.callee });
      return;
    }
    if (binding.kind === "default" && opts.propertyName) {
      // Default export that carries properties (e.g. ms.parse): property is a named symbol.
      addUsage(binding.pkg, opts.propertyName, style, node, { callee: opts.callee });
      return;
    }
    addUsage(binding.pkg, binding.symbol, style, node, { callee: opts.callee });
  };

  const requireTarget = (node: ts.Node): string | null => {
    if (!ts.isCallExpression(node)) return null;
    if (!ts.isIdentifier(node.expression) || node.expression.text !== "require") return null;
    const arg = node.arguments[0];
    if (arg && ts.isStringLiteral(arg) && targets.has(arg.text)) return arg.text;
    return null;
  };

  const rootBinding = (expr: ts.Expression): { binding: Binding; node: ts.Identifier } | null => {
    let cur: ts.Expression = expr;
    for (;;) {
      if (ts.isIdentifier(cur)) {
        const b = bindings.get(cur.text);
        return b ? { binding: b, node: cur } : null;
      }
      if (ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isTypeAssertionExpression(cur)) {
        cur = cur.expression;
        continue;
      }
      if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
        cur = cur.expression;
        continue;
      }
      if (ts.isCallExpression(cur)) return null;
      return null;
    }
  };

  const unwrapExpr = (expr: ts.Expression): ts.Expression => {
    let cur = expr;
    for (;;) {
      if (
        ts.isParenthesizedExpression(cur) ||
        ts.isNonNullExpression(cur) ||
        ts.isAsExpression(cur) ||
        ts.isSatisfiesExpression(cur) ||
        ts.isTypeAssertionExpression(cur)
      ) {
        cur = cur.expression;
        continue;
      }
      return cur;
    }
  };

  // Pass 1: collect static import bindings (and top-level require bindings).
  function collect(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const pkg = node.moduleSpecifier.text;
      if (targets.has(pkg) && !isTypeOnlyImport(node)) {
        const clause = node.importClause;
        if (!clause) {
          addDynamic(pkg, node, "side-effect import of target");
        } else {
          if (clause.name) {
            bindings.set(clause.name.text, { pkg, kind: "default", symbol: "default", style: "default" });
            addUsage(pkg, "default", "default", clause.name, { site: true, importedSymbols: ["default"], countCallsite: false });
          }
          const nb = clause.namedBindings;
          if (nb && ts.isNamespaceImport(nb)) {
            bindings.set(nb.name.text, { pkg, kind: "namespace", symbol: "*", style: "namespace" });
            addUsage(pkg, "*", "namespace", nb.name, { site: true, importedSymbols: ["*"], countCallsite: false });
          } else if (nb && ts.isNamedImports(nb)) {
            for (const el of nb.elements) {
              if (el.isTypeOnly) continue;
              const exported = (el.propertyName ?? el.name).text;
              const local = el.name.text;
              bindings.set(local, { pkg, kind: "named", symbol: exported, style: "named" });
              addUsage(pkg, exported, "named", el, { site: true, importedSymbols: [exported], countCallsite: false });
            }
          }
        }
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      const ref = node.moduleReference;
      if (ts.isExternalModuleReference(ref) && ref.expression && ts.isStringLiteral(ref.expression)) {
        const pkg = ref.expression.text;
        if (targets.has(pkg)) {
          bindings.set(node.name.text, { pkg, kind: "default", symbol: "default", style: "require" });
          addUsage(pkg, "default", "require", node.name, { site: true, importedSymbols: ["default"], countCallsite: false });
        }
      }
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer;
      const pkg = requireTarget(init);
      if (pkg) {
        handled.add(init as ts.Node);
        if (ts.isIdentifier(node.name)) {
          bindings.set(node.name.text, { pkg, kind: "default", symbol: "default", style: "require" });
          addUsage(pkg, "default", "require", node.name, { site: true, importedSymbols: ["default"], countCallsite: false });
        } else if (ts.isObjectBindingPattern(node.name)) {
          const syms: string[] = [];
          for (const el of node.name.elements) {
            if (!el.propertyName && el.name && ts.isIdentifier(el.name)) {
              // const { parse } = require('ms')
              const sym = el.name.text;
              bindings.set(el.name.text, { pkg, kind: "named", symbol: sym, style: "require" });
              syms.push(sym);
            } else if (el.propertyName && ts.isIdentifier(el.propertyName) && ts.isIdentifier(el.name)) {
              bindings.set(el.name.text, { pkg, kind: "named", symbol: el.propertyName.text, style: "require" });
              syms.push(el.propertyName.text);
            }
          }
          for (const sym of syms) addUsage(pkg, sym, "require", node, { site: true, importedSymbols: syms, countCallsite: false });
        }
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(sf);

  // Pass 2: walk references.
  function isInTypePosition(node: ts.Node): boolean {
    let cur: ts.Node | undefined = node.parent;
    while (cur) {
      if (ts.isTypeQueryNode(cur) || ts.isTypeReferenceNode(cur) || ts.isTypeAliasDeclaration(cur) || ts.isInterfaceDeclaration(cur) || ts.isTypeLiteralNode(cur)) {
        return true;
      }
      if (ts.isStatement(cur) || ts.isExpression(cur) && !ts.isIdentifier(cur)) break;
      cur = cur.parent;
    }
    return false;
  }

  function handleRequireExpression(node: ts.CallExpression, pkg: string): void {
    const parent = node.parent;
    // Inline member access: require('pkg').parse(...) or require('pkg').parse
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      const name = parent.name.text;
      const grand = parent.parent;
      if (ts.isCallExpression(grand) && grand.expression === parent) {
        addUsage(pkg, name, "require", parent, { callee: true });
      } else if (ts.isNewExpression(grand) && grand.expression === parent) {
        addUsage(pkg, name, "require", parent, { callee: true });
      } else {
        addUsage(pkg, name, "require", parent);
      }
      return;
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === node) {
      addDynamic(pkg, parent, "computed property access on require() result");
      return;
    }
    // Direct call: require('pkg')(...)
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) {
      addUsage(pkg, "default", "require", node, { callee: true });
      return;
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) return; // handled in pass 1
    if (handled.has(node)) return;
    addDynamic(pkg, node, "module object used as a value (require result)");
  }

  function walk(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) return;

    // Re-exports of the target are treated as dynamic access.
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const pkg = node.moduleSpecifier.text;
      if (targets.has(pkg)) {
        addDynamic(pkg, node, node.exportClause ? "re-export from target" : "export * from target");
        return;
      }
    }
    if (ts.isExportAssignment(node)) {
      // export default ns → module object as value
      const root = rootBinding(node.expression);
      if (root && (root.binding.kind === "namespace" || root.binding.kind === "default")) {
        addDynamic(root.binding.pkg, node, "module object re-exported as a value");
      }
    }

    if (ts.isCallExpression(node)) {
      // require('pkg') call
      const reqPkg = requireTarget(node);
      if (reqPkg) {
        handleRequireExpression(node, reqPkg);
        return;
      }
      // dynamic import('pkg')
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg) && targets.has(arg.text)) {
          addDynamic(arg.text, node, "dynamic import() of target");
          return;
        }
      }
      const callee = unwrapExpr(node.expression);
      // fn(...)
      if (ts.isIdentifier(callee)) {
        const b = bindings.get(callee.text);
        if (b && !isInTypePosition(node)) {
          addSymbolFor(b, node, { callee: true });
          for (const a of node.arguments) walk(a);
          return;
        }
      }
      // x.fn(...)
      if (ts.isPropertyAccessExpression(callee)) {
        const pa = callee;
        const paObj = unwrapExpr(pa.expression);
        // require('pkg').fn(...)
        const innerReq = requireTarget(paObj);
        if (innerReq) {
          addUsage(innerReq, pa.name.text, "require", pa, { callee: true });
          for (const a of node.arguments) walk(a);
          return;
        }
        if (ts.isIdentifier(paObj)) {
          const b = bindings.get(paObj.text);
          if (b) {
            if (b.kind === "namespace" || b.kind === "default") {
              addSymbolFor(b, pa, { callee: true, propertyName: pa.name.text });
            } else {
              addSymbolFor(b, pa, { callee: true });
            }
            for (const a of node.arguments) walk(a);
            return;
          }
        }
        // nested member e.g. ns.foo.bar() → visit expression normally
        walk(callee);
        for (const a of node.arguments) walk(a);
        return;
      }
      // x[expr](...)
      if (ts.isElementAccessExpression(callee)) {
        walk(callee);
        for (const a of node.arguments) walk(a);
        return;
      }
      // require('pkg')('x'): callee is a require call
      const calleeReq = requireTarget(callee);
      if (calleeReq) {
        addUsage(calleeReq, "default", "require", node, { callee: true });
        for (const a of node.arguments) walk(a);
        return;
      }
      walk(node.expression);
      for (const a of node.arguments) walk(a);
      return;
    }

    if (ts.isNewExpression(node)) {
      const ctor = unwrapExpr(node.expression);
      if (ts.isIdentifier(ctor)) {
        const b = bindings.get(ctor.text);
        if (b) {
          addSymbolFor(b, node, { callee: true });
          node.arguments?.forEach((a) => walk(a));
          return;
        }
      }
      if (ts.isPropertyAccessExpression(ctor) && ts.isIdentifier(unwrapExpr(ctor.expression))) {
        const objId = unwrapExpr(ctor.expression) as ts.Identifier;
        const b = bindings.get(objId.text);
        if (b) {
          addSymbolFor(b, ctor, { callee: true, propertyName: ctor.name.text });
          node.arguments?.forEach((a) => walk(a));
          return;
        }
      }
      walk(node.expression);
      node.arguments?.forEach((a) => walk(a));
      return;
    }

    if (ts.isPropertyAccessExpression(node)) {
      const expr = unwrapExpr(node.expression);
      const innerReq = requireTarget(expr);
      if (innerReq) {
        addUsage(innerReq, node.name.text, "require", node);
        return;
      }
      if (ts.isIdentifier(expr)) {
        const b = bindings.get(expr.text);
        if (b) {
          if (b.kind === "namespace" || b.kind === "default") {
            addUsage(b.pkg, node.name.text, b.style, node);
          } else {
            addUsage(b.pkg, b.symbol, b.style, node);
          }
          return;
        }
        // e.g. require('pkg').foo already handled above; other properties walk normally
      }
      walk(expr);
      return;
    }

    if (ts.isElementAccessExpression(node)) {
      const root = rootBinding(node.expression);
      if (root) {
        if (root.binding.kind === "namespace" || root.binding.kind === "default") {
          const arg = node.argumentExpression;
          if (arg && ts.isStringLiteral(arg) && ts.isIdentifier(node.expression)) {
            // ns["foo"] with a literal is a static access
            addUsage(root.binding.pkg, arg.text, root.binding.style, node);
          } else {
            addDynamic(root.binding.pkg, node, "computed property access on module object");
          }
          walk(arg);
          return;
        }
      }
      const innerReq = requireTarget(node.expression);
      if (innerReq) {
        addDynamic(innerReq, node, "computed property access on require() result");
        walk(node.argumentExpression);
        return;
      }
      walk(node.expression);
      walk(node.argumentExpression);
      return;
    }

    if (ts.isVariableDeclaration(node)) {
      // const ms = require('pkg') already handled in pass 1
      if (ts.isIdentifier(node.name) && node.initializer) {
        const root = rootBinding(node.initializer);
        if (root && ts.isIdentifier(node.initializer) && (root.binding.kind === "namespace" || root.binding.kind === "default")) {
          addDynamic(root.binding.pkg, node, "module object assigned as a value");
        } else if (root && ts.isIdentifier(node.initializer) && root.binding.kind === "named") {
          addUsage(root.binding.pkg, root.binding.symbol, root.binding.style, node);
        }
        // const m = require('pkg') is pass 1; still walk other expressions inside init
        if (!requireTarget(node.initializer)) walk(node.initializer);
        return;
      }
      // const { parse, format: fmt } = ns (namespace destructuring)
      if (ts.isObjectBindingPattern(node.name) && node.initializer) {
        const init = node.initializer;
        if (!requireTarget(init)) {
          const root = rootBinding(init);
          if (root && ts.isIdentifier(init) && root.binding.kind === "namespace") {
            const syms: string[] = [];
            for (const el of node.name.elements) {
              const propName = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name && ts.isIdentifier(el.name) ? el.name.text : null;
              if (!propName) continue;
              addUsage(root.binding.pkg, propName, root.binding.style, node);
              if (el.name && ts.isIdentifier(el.name)) {
                bindings.set(el.name.text, { pkg: root.binding.pkg, kind: "named", symbol: propName, style: root.binding.style });
                syms.push(propName);
              }
            }
            return;
          }
          walk(init);
        }
        return;
      }
      if (node.initializer) walk(node.initializer);
      return;
    }

    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const isAssign = op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
      if (isAssign) {
        const left = node.left;
        if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
          const root = rootBinding(left);
          if (root && (root.binding.kind === "namespace" || root.binding.kind === "default")) {
            addDynamic(root.binding.pkg, node, "assignment (monkey-patching) on module object");
          }
        }
        walk(node.right);
        return;
      }
      walk(node.left);
      walk(node.right);
      return;
    }

    if (ts.isDeleteExpression(node)) {
      const root = rootBinding(node.expression);
      if (root) addDynamic(root.binding.pkg, node, "delete on module export");
      walk(node.expression);
      return;
    }

    if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) {
      const root = rootBinding(node.expression);
      if (root && (root.binding.kind === "namespace" || root.binding.kind === "default")) {
        addDynamic(root.binding.pkg, node, "spreading the module object");
      } else if (root && root.binding.kind === "named") {
        addUsage(root.binding.pkg, root.binding.symbol, root.binding.style, node);
      }
      walk(node.expression);
      return;
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName)) {
        const b = bindings.get(node.tagName.text);
        if (b) {
          addSymbolFor(b, node, { callee: true });
          node.attributes.forEachChild(walk);
          return;
        }
      }
    }

    if (ts.isIdentifier(node)) {
      const b = bindings.get(node.text);
      if (b && !isInTypePosition(node)) {
        // Only flag value-position references that were not handled by a parent construct.
        let eff: ts.Node = node;
        while (
          eff.parent &&
          (ts.isParenthesizedExpression(eff.parent) ||
            ts.isAsExpression(eff.parent) ||
            ts.isNonNullExpression(eff.parent) ||
            ts.isSatisfiesExpression(eff.parent) ||
            ts.isTypeAssertionExpression(eff.parent))
        ) {
          eff = eff.parent;
        }
        const parent = eff.parent;
        const parentHandles =
          (ts.isPropertyAccessExpression(parent) && parent.expression === eff) ||
          (ts.isElementAccessExpression(parent) && parent.expression === eff) ||
          (ts.isCallExpression(parent) && parent.expression === eff) ||
          (ts.isNewExpression(parent) && parent.expression === eff) ||
          (ts.isVariableDeclaration(parent) && parent.initializer === eff) ||
          (ts.isBinaryExpression(parent) && parent.left === eff) ||
          (ts.isDeleteExpression(parent) && parent.expression === eff) ||
          (ts.isSpreadElement(parent) && parent.expression === eff) ||
          (ts.isSpreadAssignment(parent) && parent.expression === eff) ||
          ts.isImportSpecifier(parent) ||
          ts.isNamespaceImport(parent) ||
          ts.isImportClause(parent) ||
          ts.isExportSpecifier(parent) ||
          (ts.isPropertyAssignment(parent) && parent.name === eff) ||
          (ts.isBindingElement(parent) && parent.propertyName === eff) ||
          ts.isTypeOfExpression(parent) ||
          ts.isVoidExpression(parent) ||
          (ts.isConditionalExpression(parent) && parent.condition === eff);
        if (!parentHandles) {
          if (b.kind === "namespace" || b.kind === "default") {
            addDynamic(b.pkg, node, "module object used as a value");
          } else {
            addUsage(b.pkg, b.symbol, b.style, node);
          }
        }
        return;
      }
      return;
    }

    ts.forEachChild(node, walk);
  }
  walk(sf);
}
