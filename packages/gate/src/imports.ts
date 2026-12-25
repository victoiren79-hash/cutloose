import ts from "typescript";

export interface FileRewrite {
  file: string;
  code: string;
  occurrences: number;
}

export interface RewriteSummary {
  files: FileRewrite[];
  totalOccurrences: number;
}

function posixDir(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

/** Compute the relative, extensionless import specifier from a file to the shim entry. */
export function computeShimSpecifier(fromFileRepoRel: string, shimEntryRepoRel: string): string {
  const from = posixDir(fromFileRepoRel).split("/").filter(Boolean);
  const to = shimEntryRepoRel.replace(/\\/g, "/").replace(/\.(ts|tsx|mts|cts|js|mjs|cjs)$/i, "").split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  const ups = from.length - i;
  const parts = [...Array(ups).fill(".."), ...to.slice(i)];
  const rel = parts.join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

interface Replacement {
  start: number;
  end: number;
  text: string;
}

/**
 * Rewrite every static reference to `targetName` (imports, re-exports, require,
 * literal dynamic import, TS import-equals) so it points at the replacement shim.
 * Purely mechanical AST-driven edit; no model in the loop.
 */
export function rewriteImportsInFile(filePath: string, content: string, targetName: string, shimEntryRepoRel: string): FileRewrite {
  const spec = computeShimSpecifier(filePath, shimEntryRepoRel);
  const ext = filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : /\.(ts|mts|cts)$/.test(filePath) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, ext);
  const replacements: Replacement[] = [];

  const addLiteral = (lit: ts.StringLiteral): void => {
    if (lit.text !== targetName) return;
    const start = lit.getStart(sf);
    replacements.push({ start, end: lit.getEnd(), text: JSON.stringify(spec) });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) addLiteral(node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) addLiteral(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) {
      addLiteral(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const arg = node.arguments[0];
      if ((isRequire || isDynamicImport) && arg && ts.isStringLiteral(arg)) addLiteral(arg);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (replacements.length === 0) return { file: filePath, code: content, occurrences: 0 };
  // Apply descending by offset so earlier positions stay valid.
  replacements.sort((a, b) => b.start - a.start);
  let out = content;
  for (const r of replacements) out = out.slice(0, r.start) + r.text + out.slice(r.end);
  return { file: filePath, code: out, occurrences: replacements.length };
}
