import { useEffect, useState } from "react";
import type { ChatMode } from "../types/vyrkyr";
import type { InspectorTab } from "./InspectorDock";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onClearSession: () => void;
  onOpenDrawerTab: (tab: InspectorTab) => void;
  onSwitchMode: (mode: ChatMode) => void;
}

interface CommandItem {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onClearSession,
  onOpenDrawerTab,
  onSwitchMode,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const commands: CommandItem[] = [
    { id: "new-chat", label: "New chat", hint: "Session", run: onClearSession },
    { id: "mode-auto", label: "Mode: Auto", hint: "Mode", run: () => onSwitchMode("auto") },
    { id: "mode-worker", label: "Mode: Browser + OS", hint: "Mode", run: () => onSwitchMode("openclaw") },
    { id: "mode-fast", label: "Mode: Fast Chat", hint: "Mode", run: () => onSwitchMode("direct") },
    { id: "tab-screen", label: "Open Screen panel", hint: "Panel", run: () => onOpenDrawerTab("screen") },
    { id: "tab-files", label: "Open Files panel", hint: "Panel", run: () => onOpenDrawerTab("files") },
    { id: "tab-status", label: "Open Status panel", hint: "Panel", run: () => onOpenDrawerTab("status") },
  ];

  const filtered = commands.filter((c) =>
    c.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Quick actions"
      onClick={onClose}
    >
      <div className="palette-dialog" onClick={(e) => e.stopPropagation()}>
        <input
          type="text"
          className="text-input"
          placeholder="Search actions..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <div className="file-list">
          {filtered.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              className="file-item"
              onClick={() => {
                cmd.run();
                onClose();
              }}
            >
              <span>{cmd.label}</span>
              <span style={{ color: "var(--signal)" }}>{cmd.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
