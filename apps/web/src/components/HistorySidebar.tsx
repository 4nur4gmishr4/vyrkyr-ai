import { useState, type FormEvent } from "react";
import type { ChatSessionSummary, UsageQuota, UserProfile } from "../types/vyrkyr";
import { CheckIcon, PencilIcon, PlusIcon, TrashIcon, UserIcon } from "./Icons";

interface HistorySidebarProps {
  sessions: ChatSessionSummary[];
  activeSessionId: string;
  onSelectSession: (id: string) => void;
  onNewChat: () => void;
  onRenameSession: (id: string, title: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  activeProvidersCount: number;
  user: UserProfile | null;
  role: "user" | "operator" | null;
  usage: UsageQuota;
  onOpenProfile: () => void;
}

function formatShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function HistorySidebar({
  sessions,
  activeSessionId,
  onSelectSession,
  onNewChat,
  onRenameSession,
  onDeleteSession,
  activeProvidersCount,
  user,
  role,
  usage,
  onOpenProfile,
}: HistorySidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");

  const commitRename = async (e: FormEvent, id: string) => {
    e.preventDefault();
    const clean = editTitle.trim();
    setEditingId(null);
    if (!clean) return;
    await onRenameSession(id, clean);
  };

  return (
    <aside className="history-sidebar" aria-label="Conversation History">
      <div className="sidebar-head">
        <button type="button" className="sidebar-new-btn" onClick={onNewChat}>
          <PlusIcon />
          <span>New chat</span>
        </button>
      </div>

      <div className="sidebar-list" role="list">
        {sessions.length === 0 ? (
          <div className="sidebar-empty">Your chats are saved automatically.</div>
        ) : (
          sessions.map((sess) => {
            const isActive = sess.id === activeSessionId;
            const isEditing = editingId === sess.id;

            return (
              <div
                key={sess.id}
                role="listitem"
                className="sidebar-item"
                data-active={isActive ? "true" : "false"}
              >
                {isEditing ? (
                  <form className="sidebar-rename-form" onSubmit={(e) => void commitRename(e, sess.id)}>
                    <input
                      type="text"
                      aria-label="Rename conversation"
                      className="sidebar-rename-input"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditingId(null);
                      }}
                      autoFocus
                    />
                    <button type="submit" className="action-icon-btn" aria-label="Save title">
                      <CheckIcon />
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      className="sidebar-select-btn"
                      onClick={() => onSelectSession(sess.id)}
                      aria-current={isActive ? "page" : undefined}
                    >
                      <span className="sidebar-item-title">{sess.title}</span>
                      <span className="sidebar-item-meta">
                        {formatShortTime(sess.updatedAt)}
                      </span>
                    </button>

                    <div className="sidebar-item-tools">
                      <button
                        type="button"
                        className="action-icon-btn"
                        aria-label={`Rename ${sess.title}`}
                        title="Rename"
                        onClick={() => {
                          setEditingId(sess.id);
                          setEditTitle(sess.title);
                        }}
                      >
                        <PencilIcon />
                      </button>
                      <button
                        type="button"
                        className="action-icon-btn"
                        aria-label={`Delete ${sess.title}`}
                        title="Delete"
                        onClick={() => void onDeleteSession(sess.id)}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="sidebar-foot">
        <button
          type="button"
          className="sidebar-account-btn"
          onClick={onOpenProfile}
          aria-label="Account profile and API keys"
        >
          <span className="sidebar-account-main">
            <UserIcon />
            <span className="sidebar-account-name">
              {user?.name || user?.email || "Account"}
            </span>
          </span>
          <span className="sidebar-account-meta">
            <span
              className="status-dot-static"
              data-ok={activeProvidersCount > 0 ? "true" : "false"}
            />
            <span>
              {role === "user"
                ? `${usage.usedToday}/${usage.dailyLimit}`
                : `${activeProvidersCount} routes`}
            </span>
          </span>
        </button>
      </div>
    </aside>
  );
}
