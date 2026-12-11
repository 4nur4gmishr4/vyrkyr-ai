import { useEffect, useState } from "react";
import type { ChatTurnItem } from "../types/vyrkyr";
import {
  AbortSquareIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PencilIcon,
  RefreshIcon,
  SpeakerIcon,
} from "./Icons";

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function stripMarkdownForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " Code block omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_~|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function triggerMarkdownDownload(content: string, turnId: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vyrkyr-${turnId.slice(0, 8)}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

interface AssistantActionsProps {
  turn: ChatTurnItem;
  disabled: boolean;
  onRegenerate: (turnId: string) => void;
  onRefine: (instruction: string) => void;
}

export function AssistantActions({
  turn,
  disabled,
  onRegenerate,
  onRefine,
}: AssistantActionsProps) {
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const speechAvailable =
    typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined";

  useEffect(() => {
    return () => {
      if (speaking && typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, [speaking]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(turn.content);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleSpeakToggle = () => {
    if (!speechAvailable) return;
    const synth = window.speechSynthesis;
    if (speaking) {
      synth.cancel();
      setSpeaking(false);
      return;
    }
    synth.cancel();
    const spoken = stripMarkdownForSpeech(turn.content);
    if (!spoken) return;
    const utter = new SpeechSynthesisUtterance(spoken);
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    setSpeaking(true);
    synth.speak(utter);
  };

  if (!turn.content && !turn.error) return null;

  return (
    <div className="msg-action-bar" role="toolbar" aria-label="Response actions">
      <div className="msg-action-group">
        <button
          type="button"
          className="msg-action-btn"
          onClick={() => void handleCopy()}
          aria-label="Copy response"
          title="Copy"
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>

        <button
          type="button"
          className="msg-action-btn"
          disabled={disabled}
          onClick={() => onRegenerate(turn.id)}
          aria-label="Regenerate response"
          title="Regenerate"
        >
          <RefreshIcon />
          <span>Retry</span>
        </button>

        <button
          type="button"
          className="msg-action-btn"
          disabled={disabled || !turn.content}
          onClick={() => onRefine("Condense the previous response into concise key points only.")}
          aria-label="Make shorter"
        >
          <span>Shorter</span>
        </button>

        <button
          type="button"
          className="msg-action-btn"
          disabled={disabled || !turn.content}
          onClick={() => onRefine("Expand the previous response with step-by-step details.")}
          aria-label="More detail"
        >
          <span>More detail</span>
        </button>

        {speechAvailable && turn.content && (
          <button
            type="button"
            className="msg-action-btn"
            onClick={handleSpeakToggle}
            aria-label={speaking ? "Stop reading" : "Read aloud"}
            title={speaking ? "Stop reading" : "Read aloud"}
          >
            {speaking ? <AbortSquareIcon /> : <SpeakerIcon />}
            <span>{speaking ? "Stop" : "Listen"}</span>
          </button>
        )}

        {turn.content && (
          <button
            type="button"
            className="msg-action-btn"
            onClick={() => triggerMarkdownDownload(turn.content, turn.id)}
            aria-label="Download Markdown"
            title="Download Markdown"
          >
            <DownloadIcon />
            <span>Save</span>
          </button>
        )}
      </div>

      {typeof turn.latencyMs === "number" && (
        <span className="msg-meta-note">
          {(turn.latencyMs / 1000).toFixed(1)}s
        </span>
      )}
    </div>
  );
}

interface UserActionsProps {
  content: string;
  disabled: boolean;
  onStartEdit: () => void;
}

export function UserActions({ content, disabled, onStartEdit }: UserActionsProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(content);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className="user-action-row" role="toolbar" aria-label="Message actions">
      <button
        type="button"
        className="msg-action-btn"
        onClick={() => void handleCopy()}
        aria-label="Copy message"
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      <button
        type="button"
        className="msg-action-btn"
        disabled={disabled}
        onClick={onStartEdit}
        aria-label="Edit message"
      >
        <PencilIcon />
        <span>Edit</span>
      </button>
    </div>
  );
}
