import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface StoredTokenUsage {
  prompt: number;
  completion: number;
  total: number;
}

export interface StoredToolTrace {
  id: string;
  name: string;
  arguments: string;
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  route?: string;
  model?: string;
  latencyMs?: number;
  tokens?: StoredTokenUsage;
  tools?: StoredToolTrace[];
  takeoverRequired?: boolean;
  error?: string;
  createdAt: string;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastPreview: string;
}

export interface AppendMessageInput {
  id?: string;
  role: "user" | "assistant";
  content: string;
  route?: string;
  model?: string;
  latencyMs?: number;
  tokens?: StoredTokenUsage;
  tools?: StoredToolTrace[];
  takeoverRequired?: boolean;
  error?: string;
}

function safeJsonParse<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function deriveSessionTitle(message: string): string {
  const compact = message.replace(/\s+/g, " ").trim();
  if (!compact) return "New conversation";
  return compact.length > 56 ? `${compact.slice(0, 53)}...` : compact;
}

/** Persistent SQLite store for Vyrkyr conversations and turns (zero native addons via node:sqlite). */
export class ChatStore {
  private readonly db: DatabaseSync;

  constructor(dataDir: string, dbFileName = "vyrkyr.sqlite") {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, dbFileName);
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        route TEXT,
        model TEXT,
        latency_ms INTEGER,
        tokens_json TEXT,
        tools_json TEXT,
        takeover_required INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_id, seq);
      CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
    `);
  }

  close(): void {
    this.db.close();
  }

  listSessions(): ChatSessionSummary[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          s.id,
          s.title,
          s.created_at,
          s.updated_at,
          COUNT(m.id) AS message_count,
          COALESCE(
            (SELECT content FROM messages m2 WHERE m2.session_id = s.id ORDER BY m2.seq DESC LIMIT 1),
            ''
          ) AS last_content
        FROM sessions s
        LEFT JOIN messages m ON m.session_id = s.id
        GROUP BY s.id
        ORDER BY s.updated_at DESC
        LIMIT 100
      `,
      )
      .all() as Array<{
      id: string;
      title: string;
      created_at: string;
      updated_at: string;
      message_count: number;
      last_content: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count ?? 0),
      lastPreview: deriveSessionTitle(row.last_content || "").replace(/^New conversation$/, ""),
    }));
  }

  getSession(sessionId: string): ChatSessionSummary | null {
    const row = this.db
      .prepare(
        `
        SELECT
          s.id,
          s.title,
          s.created_at,
          s.updated_at,
          COUNT(m.id) AS message_count,
          COALESCE(
            (SELECT content FROM messages m2 WHERE m2.session_id = s.id ORDER BY m2.seq DESC LIMIT 1),
            ''
          ) AS last_content
        FROM sessions s
        LEFT JOIN messages m ON m.session_id = s.id
        WHERE s.id = ?
        GROUP BY s.id
      `,
      )
      .get(sessionId) as
      | {
          id: string;
          title: string;
          created_at: string;
          updated_at: string;
          message_count: number;
          last_content: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count ?? 0),
      lastPreview: deriveSessionTitle(row.last_content || "").replace(/^New conversation$/, ""),
    };
  }

  ensureSession(sessionId: string, title = "New conversation"): ChatSessionSummary {
    const existing = this.getSession(sessionId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const safeTitle = title.trim().slice(0, 80) || "New conversation";
    this.db
      .prepare("INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(sessionId, safeTitle, now, now);
    return {
      id: sessionId,
      title: safeTitle,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      lastPreview: "",
    };
  }

  createSession(title = "New conversation", id?: string): ChatSessionSummary {
    const sessionId = (id?.trim() || `chat-${crypto.randomUUID().slice(0, 12)}`).slice(0, 128);
    return this.ensureSession(sessionId, title);
  }

  renameSession(sessionId: string, title: string): ChatSessionSummary | null {
    const clean = title.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!clean) return this.getSession(sessionId);
    const now = new Date().toISOString();
    const info = this.db
      .prepare("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
      .run(clean, now, sessionId);
    if (info.changes === 0) return null;
    return this.getSession(sessionId);
  }

  deleteSession(sessionId: string): boolean {
    const info = this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return Number(info.changes) > 0;
  }

  getMessages(sessionId: string): StoredMessage[] {
    const rows = this.db
      .prepare(
        `
        SELECT id, session_id, seq, role, content, route, model, latency_ms,
               tokens_json, tools_json, takeover_required, error, created_at
        FROM messages
        WHERE session_id = ?
        ORDER BY seq ASC
      `,
      )
      .all(sessionId) as Array<{
      id: string;
      session_id: string;
      seq: number;
      role: "user" | "assistant";
      content: string;
      route: string | null;
      model: string | null;
      latency_ms: number | null;
      tokens_json: string | null;
      tools_json: string | null;
      takeover_required: number;
      error: string | null;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      seq: Number(row.seq),
      role: row.role,
      content: row.content,
      route: row.route ?? undefined,
      model: row.model ?? undefined,
      latencyMs: row.latency_ms !== null ? Number(row.latency_ms) : undefined,
      tokens: safeJsonParse<StoredTokenUsage>(row.tokens_json),
      tools: safeJsonParse<StoredToolTrace[]>(row.tools_json),
      takeoverRequired: row.takeover_required === 1,
      error: row.error ?? undefined,
      createdAt: row.created_at,
    }));
  }

  appendMessage(sessionId: string, input: AppendMessageInput): StoredMessage {
    this.ensureSession(sessionId);
    const now = new Date().toISOString();
    const id = input.id?.trim() || crypto.randomUUID();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const seqRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE session_id = ?")
        .get(sessionId) as { max_seq: number };
      const nextSeq = Number(seqRow?.max_seq ?? 0) + 1;

      this.db
        .prepare(
          `
          INSERT INTO messages (
            id, session_id, seq, role, content, route, model, latency_ms,
            tokens_json, tools_json, takeover_required, error, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          id,
          sessionId,
          nextSeq,
          input.role,
          input.content,
          input.route ?? null,
          input.model ?? null,
          typeof input.latencyMs === "number" ? Math.round(input.latencyMs) : null,
          input.tokens ? JSON.stringify(input.tokens) : null,
          input.tools && input.tools.length > 0 ? JSON.stringify(input.tools) : null,
          input.takeoverRequired ? 1 : 0,
          input.error ?? null,
          now,
        );

      // Auto-title brand new sessions from the first user prompt
      if (input.role === "user") {
        const sRow = this.db
          .prepare("SELECT title FROM sessions WHERE id = ?")
          .get(sessionId) as { title: string } | undefined;
        if (sRow?.title === "New conversation") {
          this.db
            .prepare("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
            .run(deriveSessionTitle(input.content), now, sessionId);
        } else {
          this.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, sessionId);
        }
      } else {
        this.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, sessionId);
      }

      this.db.exec("COMMIT");
      return {
        id,
        sessionId,
        seq: nextSeq,
        role: input.role,
        content: input.content,
        route: input.route,
        model: input.model,
        latencyMs: input.latencyMs,
        tokens: input.tokens,
        tools: input.tools,
        takeoverRequired: Boolean(input.takeoverRequired),
        error: input.error,
        createdAt: now,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Deletes messages from `fromMessageId` onward (inclusive by default) for Edit/Regenerate flows. */
  truncateFromMessage(sessionId: string, fromMessageId: string, inclusive = true): number {
    const target = this.db
      .prepare("SELECT seq FROM messages WHERE id = ? AND session_id = ?")
      .get(fromMessageId, sessionId) as { seq: number } | undefined;
    if (!target) return 0;

    const op = inclusive ? ">=" : ">";
    const info = this.db
      .prepare(`DELETE FROM messages WHERE session_id = ? AND seq ${op} ?`)
      .run(sessionId, Number(target.seq));
    this.db
      .prepare("UPDATE sessions SET updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), sessionId);
    return Number(info.changes);
  }
}
