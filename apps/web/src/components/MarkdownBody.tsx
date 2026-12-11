import { useState, type ReactNode } from "react";
import { CopyIcon } from "./Icons";

interface MarkdownBodyProps {
  text: string;
}

function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const parts = line.split(/(`[^`]+`|\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/g);
  return parts.map((part, idx) => {
    const k = `${keyPrefix}-${idx}`;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return <code key={k}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return <strong key={k}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("http://") || part.startsWith("https://")) {
      return (
        <a key={k} className="md-link" href={part} target="_blank" rel="noopener noreferrer">
          {part}
        </a>
      );
    }
    return part;
  });
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="md-code-wrap">
      <div className="md-code-head">
        <span>{lang || "text"}</span>
        <button type="button" className="ghost-btn" onClick={() => void handleCopy()}>
          <CopyIcon />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Safe, dependency-free Markdown & fenced code block renderer. */
export function MarkdownBody({ text }: MarkdownBodyProps) {
  const blocks: Array<{ kind: "code"; lang: string; content: string } | { kind: "text"; content: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      blocks.push({ kind: "text", content: text.slice(lastIdx, match.index) });
    }
    blocks.push({ kind: "code", lang: match[1] ?? "", content: (match[2] ?? "").replace(/\n$/, "") });
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    blocks.push({ kind: "text", content: text.slice(lastIdx) });
  }

  return (
    <div className="md-body">
      {blocks.map((block, bIdx) => {
        if (block.kind === "code") {
          return <CodeBlock key={`b-${bIdx}`} lang={block.lang} code={block.content} />;
        }

        const lines = block.content.split(/\r?\n/);
        const nodes: ReactNode[] = [];
        let listItems: string[] = [];

        const flushList = (key: string) => {
          if (listItems.length === 0) return;
          nodes.push(
            <ul key={key}>
              {listItems.map((item, iIdx) => (
                <li key={`${key}-li-${iIdx}`}>{renderInline(item, `${key}-li-${iIdx}`)}</li>
              ))}
            </ul>,
          );
          listItems = [];
        };

        lines.forEach((line, lIdx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
            listItems.push(trimmed.slice(2));
          } else {
            flushList(`ul-${bIdx}-${lIdx}`);
            if (trimmed.length > 0) {
              nodes.push(<p key={`p-${bIdx}-${lIdx}`}>{renderInline(line, `p-${bIdx}-${lIdx}`)}</p>);
            }
          }
        });
        flushList(`ul-${bIdx}-end`);

        return nodes;
      })}
    </div>
  );
}
