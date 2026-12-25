import { sha256Hex } from "@cutloose/core";

/** Tokenize source for clean-room similarity: identifiers, numbers, operators; strings normalised. */
export function tokenizeSource(content: string): string[] {
  // Strip comments first so comment rewrites don't hide or fake similarity.
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
  const re = /[A-Za-z_$][A-Za-z0-9_$]*|\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|===|!==|=>|==|!=|<=|>=|&&|\|\||\?\?|\+\+|--|[+\-*/%<>=!&|^~?:.,;()[\]{}]/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    const tok = m[0];
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) out.push("§str");
    else out.push(tok.toLowerCase());
  }
  return out;
}

function ngrams(tokens: string[], k: number): Set<string> {
  const out = new Set<string>();
  if (tokens.length < k) return out;
  for (let i = 0; i + k <= tokens.length; i++) {
    out.add(sha256Hex(tokens.slice(i, i + k).join("\u0001")));
  }
  return out;
}

export interface SimilarityResult {
  score: number;
  candidateGrams: number;
  originalGrams: number;
  sharedGrams: number;
  k: number;
}

/**
 * Clean-room similarity: fraction of the candidate's 5-token n-grams that also
 * appear anywhere in the original package source. A from-scratch implementation
 * from the behavioral contract scores near zero; copied code scores high.
 */
export function computeSimilarity(
  candidateFiles: { path: string; content: string }[],
  originalFiles: { path: string; content: string }[],
  k = 5,
): SimilarityResult {
  const candGrams = new Set<string>();
  for (const f of candidateFiles) {
    if (f.path.endsWith(".json")) continue;
    for (const g of ngrams(tokenizeSource(f.content), k)) candGrams.add(g);
  }
  const origGrams = new Set<string>();
  for (const f of originalFiles) {
    for (const g of ngrams(tokenizeSource(f.content), k)) origGrams.add(g);
  }
  let shared = 0;
  for (const g of candGrams) if (origGrams.has(g)) shared++;
  const score = candGrams.size === 0 ? 0 : Number((shared / candGrams.size).toFixed(4));
  return { score, candidateGrams: candGrams.size, originalGrams: origGrams.size, sharedGrams: shared, k };
}
