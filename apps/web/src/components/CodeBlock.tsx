import { useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/lib/csv";
import { cn } from "./cn";

export interface CodeBlockProps {
  code: string;
  language?: "sql" | "json" | "text";
  copyable?: boolean;
  maxHeight?: number;
  /** Wrap long lines instead of scrolling horizontally. Default true for sql. */
  wrap?: boolean;
  className?: string;
}

const KEYWORDS = new Set(
  (
    "select from where group by order having limit offset join inner left right full outer cross on using as distinct and or not in between like ilike is null " +
    "exists case when then else end union all intersect except with asc desc nulls first last insert into values update set delete returning explain analyze " +
    "create table alter add constraint primary key foreign references unique check default index drop truncate grant revoke to generated always identity " +
    "true false over partition filter cascade restrict if schema view begin commit rollback"
  ).split(" "),
);

type TokenKind = "kw" | "str" | "num" | "com" | "ident" | "plain";
const TOKEN_CLASS: Record<TokenKind, string> = {
  kw: "text-accent font-semibold",
  str: "text-success",
  num: "text-warning",
  com: "text-subtle italic",
  ident: "text-info",
  plain: "",
};

const SQL_TOKEN = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*')|("(?:[^"]|"")*")|(\b\d+(?:\.\d+)?\b)|(:?[A-Za-z_][A-Za-z0-9_$]*)/g;

function highlightSql(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of code.matchAll(SQL_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) out.push(code.slice(last, index));
    const text = match[0];
    let kind: TokenKind = "plain";
    if (match[1]) kind = "com";
    else if (match[2]) kind = "str";
    else if (match[3]) kind = "ident";
    else if (match[4]) kind = "num";
    else if (match[5]) kind = text.startsWith(":") ? "ident" : KEYWORDS.has(text.toLowerCase()) ? "kw" : "plain";
    out.push(
      kind === "plain" ? (
        text
      ) : (
        <span key={key++} className={TOKEN_CLASS[kind]}>
          {text}
        </span>
      ),
    );
    last = index + text.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

/** Read-only code display with a light SQL highlighter and a copy button. For editing use SqlEditor. */
export function CodeBlock({ code, language = "text", copyable = true, maxHeight, wrap, className }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const content = useMemo(() => (language === "sql" ? highlightSql(code) : code), [code, language]);
  const shouldWrap = wrap ?? language === "sql";

  async function onCopy() {
    if (await copyText(code)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  return (
    <div className={cn("group relative rounded-md border border-line bg-sunken", className)}>
      {copyable && (
        <button
          type="button"
          onClick={() => void onCopy()}
          aria-label={copied ? "Copied" : "Copy to clipboard"}
          title={copied ? "Copied" : "Copy"}
          className="absolute right-1.5 top-1.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md border border-line bg-surface text-muted opacity-70 shadow-sm transition-opacity hover:text-fg focus:opacity-100 group-hover:opacity-100"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
      )}
      <pre
        tabIndex={0}
        style={maxHeight ? { maxHeight } : undefined}
        className={cn(
          "overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-fg",
          copyable && "pr-11",
          shouldWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
        )}
      >
        <code>{content}</code>
      </pre>
    </div>
  );
}
