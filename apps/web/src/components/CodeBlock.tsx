"use client";

import { useMemo, useState } from "react";
import { WrapText } from "lucide-react";
import { CopyButton } from "./CopyButton";

type Lang = "ts" | "js" | "json" | "bash" | "yaml" | "text" | "md";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface Token {
  cls: string | null;
  text: string;
}

const TS_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b(?:const|let|var|function|return|if|else|for|while|do|import|export|from|default|async|await|throw|new|typeof|instanceof|class|extends|interface|type|enum|switch|case|break|continue|try|catch|finally|void|null|undefined|true|false|as|in|of|readonly|implements|declare|namespace)\b)|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_$][\w$]*(?=\s*\())|([{}[\]();,.:?=+\-*/%<>!&|^~]+)/g;

const JSON_RE = /("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b(?:true|false|null)\b)|([{}[\],:])/g;

const BASH_RE = /(#[^\n]*)|("(?:\\.|[^"\\])*"|'[^']*')|(\$\{?[A-Za-z_][\w]*\}?|\b(?:npx|npm|node|tsx|cd|export)\b)|((?:^|\s)--?[A-Za-z][\w-]*)|([|&;<>()])/g;

const YAML_RE = /(#[^\n]*)|([A-Za-z0-9_.-]+(?=\s*:))|("(?:\\.|[^"\\])*"|'[^']*')|(\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b)|([[\]{},:])/g;

function tokenClass(lang: Lang, groupIndex: number): string {
  if (lang === "json") {
    return ["tok-key", "tok-string", "tok-number", "tok-bool", "tok-punct"][groupIndex] ?? "";
  }
  if (lang === "bash") {
    return ["tok-comment", "tok-string", "tok-keyword", "tok-number", "tok-punct"][groupIndex] ?? "";
  }
  if (lang === "yaml") {
    return ["tok-comment", "tok-key", "tok-string", "tok-number", "tok-punct"][groupIndex] ?? "";
  }
  return ["tok-comment", "tok-string", "tok-keyword", "tok-number", "tok-fn", "tok-punct"][groupIndex] ?? "";
}

function tokenize(code: string, lang: Lang): Token[] {
  if (lang === "text" || lang === "md") return [{ cls: null, text: code }];
  const re = lang === "json" ? JSON_RE : lang === "bash" ? BASH_RE : lang === "yaml" ? YAML_RE : TS_RE;
  re.lastIndex = 0;
  const out: Token[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    if (m.index > last) out.push({ cls: null, text: code.slice(last, m.index) });
    let groupIndex = 1;
    for (let g = 1; g < m.length; g++) {
      if (m[g] !== undefined) {
        groupIndex = g;
        break;
      }
    }
    out.push({ cls: tokenClass(lang, groupIndex - 1), text: m[0] });
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < code.length) out.push({ cls: null, text: code.slice(last) });
  return out;
}

/** Split token stream into lines, keeping per-line token fragments. */
function toLines(tokens: Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const tok of tokens) {
    const parts = tok.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part.length > 0) {
        const target = lines[lines.length - 1];
        const prev = target[target.length - 1];
        if (prev && prev.cls === tok.cls) prev.text += part;
        else target.push({ cls: tok.cls, text: part });
      }
    });
  }
  return lines;
}

function renderLine(line: Token[]): React.ReactNode {
  if (line.length === 0) return "\u00a0";
  return line.map((tok, i) =>
    tok.cls ? (
      <span key={i} className={tok.cls}>
        {tok.text}
      </span>
    ) : (
      <span key={i}>{tok.text}</span>
    ),
  );
}

// Keep escapeHtml referenced for environments where we want plain fallback.
void escapeHtml;

export function CodeBlock({
  code,
  language = "text",
  title,
  lineNumbers = true,
  maxHeight,
  defaultWrap = false,
  allowWrap = true,
  copyable = true,
  className = "",
}: {
  code: string;
  language?: Lang;
  title?: string;
  lineNumbers?: boolean;
  maxHeight?: number;
  defaultWrap?: boolean;
  allowWrap?: boolean;
  copyable?: boolean;
  className?: string;
}) {
  const [wrap, setWrap] = useState(defaultWrap);
  const lines = useMemo(() => toLines(tokenize(code, language)), [code, language]);
  return (
    <div className={`code ${className}`.trim()}>
      {title || copyable || allowWrap ? (
        <div className="code__bar">
          <span className="code__title">{title ?? language}</span>
          <span className="code__actions">
            {allowWrap ? (
              <button
                type="button"
                className="copy-btn"
                onClick={() => setWrap((w) => !w)}
                aria-pressed={wrap}
                aria-label={wrap ? "Disable line wrapping" : "Wrap long lines"}
                title={wrap ? "Disable wrapping" : "Wrap long lines"}
              >
                <WrapText size={13} aria-hidden="true" />
              </button>
            ) : null}
            {copyable ? <CopyButton text={code} ariaLabel="Copy code" /> : null}
          </span>
        </div>
      ) : null}
      <pre
        className={`code__pre ${wrap ? "code__pre--wrap" : ""}`}
        style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}
        tabIndex={0}
        aria-label={title ?? `${language} code`}
      >
        {lineNumbers
          ? lines.map((line, i) => (
              <div className="code__line" key={i}>
                <span className="code__ln" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="code__text">{renderLine(line)}</span>
              </div>
            ))
          : lines.map((line, i) => (
              <div className="code__line" key={i}>
                <span className="code__text">{renderLine(line)}</span>
              </div>
            ))}
      </pre>
    </div>
  );
}
