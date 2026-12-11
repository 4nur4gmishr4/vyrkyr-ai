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

interface SessionRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count?: number | string;
  last_preview?: string | null;
}

interface MessageRow {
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

/** Cloudflare D1 prepared-statement store for sessions and conversation turns. */
export class D1ChatStore {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async ensureSession(sessionId: string, title = "New conversation"): Promise<ChatSessionSummary> {
    const existing = await this.getSession(sessionId);
    if (existing) return existing;

    const now = new Date().toISOString();
    await this.db
      .prepare(
        "INSERT OR IGNORE INTO sessions (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
      )
      .bind(sessionId, title, now, now)
      .run();

    const created = await this.getSession(sessionId);
    return (
      created ?? {
        id: sessionId,
        title,
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        lastPreview: "",
      }
    );
  }

  async createSession(title?: string, requestedId?: string): Promise<ChatSessionSummary> {
    const id = requestedId?.trim() || `chat-${crypto.randomUUID().slice(0, 8)}`;
    const cleanTitle = title?.trim() || "New conversation";
    return this.ensureSession(id, cleanTitle);
  }

  async getSession(sessionId: string): Promise<ChatSessionSummary | null> {
    const row = await this.db
      .prepare(
        `SELECT s.id, s.title, s.created_at, s.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT m2.content FROM messages m2 WHERE m2.session_id = s.id ORDER BY m2.seq DESC LIMIT 1) AS last_preview
         FROM sessions s WHERE s.id = ?1`,
      )
      .bind(sessionId)
      .first<SessionRow>();
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count ?? 0),
      lastPreview: (row.last_preview ?? "").replace(/\s+/g, " ").trim().slice(0, 96),
    };
  }

  async listSessions(limit = 50): Promise<ChatSessionSummary[]> {
    const res = await this.db
      .prepare(
        `SELECT s.id, s.title, s.created_at, s.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT m2.content FROM messages m2 WHERE m2.session_id = s.id ORDER BY m2.seq DESC LIMIT 1) AS last_preview
         FROM sessions s
         ORDER BY s.updated_at DESC
         LIMIT ?1`,
      )
      .bind(limit)
      .all<SessionRow>();

    return (res.results ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count ?? 0),
      lastPreview: (row.last_preview ?? "").replace(/\s+/g, " ").trim().slice(0, 96),
    }));
  }

  async renameSession(sessionId: string, title: string): Promise<ChatSessionSummary | null> {
    const cleanTitle = title.trim().slice(0, 80);
    if (!cleanTitle) return null;
    const now = new Date().toISOString();
    const res = await this.db
      .prepare("UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3")
      .bind(cleanTitle, now, sessionId)
      .run();
    if ((res.meta?.changes ?? 0) === 0) return null;
    return this.getSession(sessionId);
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    await this.db.prepare("DELETE FROM messages WHERE session_id = ?1").bind(sessionId).run();
    const res = await this.db.prepare("DELETE FROM sessions WHERE id = ?1").bind(sessionId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async getMessages(sessionId: string): Promise<StoredMessage[]> {
    const res = await this.db
      .prepare(
        `SELECT id, session_id, seq, role, content, route, model, latency_ms,
                tokens_json, tools_json, takeover_required, error, created_at
         FROM messages
         WHERE session_id = ?1
         ORDER BY seq ASC`,
      )
      .bind(sessionId)
      .all<MessageRow>();

    return (res.results ?? []).map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      seq: row.seq,
      role: row.role,
      content: row.content,
      route: row.route ?? undefined,
      model: row.model ?? undefined,
      latencyMs: row.latency_ms ?? undefined,
      tokens: safeJsonParse<StoredTokenUsage>(row.tokens_json),
      tools: safeJsonParse<StoredToolTrace[]>(row.tools_json),
      takeoverRequired: row.takeover_required === 1,
      error: row.error ?? undefined,
      createdAt: row.created_at,
    }));
  }

  async appendMessage(sessionId: string, input: AppendMessageInput): Promise<StoredMessage> {
    const session = await this.ensureSession(sessionId);
    const id = input.id?.trim() || crypto.randomUUID();
    const now = new Date().toISOString();

    const seqRow = await this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE session_id = ?1")
      .bind(sessionId)
      .first<{ next_seq: number }>();
    const nextSeq = Number(seqRow?.next_seq ?? 1);

    await this.db
      .prepare(
        `INSERT INTO messages (
           id, session_id, seq, role, content, route, model, latency_ms,
           tokens_json, tools_json, takeover_required, error, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
      )
      .bind(
        id,
        sessionId,
        nextSeq,
        input.role,
        input.content,
        input.route ?? null,
        input.model ?? null,
        input.latencyMs ?? null,
        input.tokens ? JSON.stringify(input.tokens) : null,
        input.tools && input.tools.length > 0 ? JSON.stringify(input.tools) : null,
        input.takeoverRequired ? 1 : 0,
        input.error ?? null,
        now,
      )
      .run();

    const shouldAutoTitle =
      input.role === "user" &&
      (session.title === "New conversation" || session.title === "Main") &&
      nextSeq === 1;

    await this.db
      .prepare("UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3")
      .bind(shouldAutoTitle ? deriveSessionTitle(input.content) : session.title, now, sessionId)
      .run();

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
      takeoverRequired: input.takeoverRequired ?? false,
      error: input.error,
      createdAt: now,
    };
  }

  async truncateFromMessage(
    sessionId: string,
    messageId: string,
    inclusive = true,
  ): Promise<number> {
    const row = await this.db
      .prepare("SELECT seq FROM messages WHERE id = ?1 AND session_id = ?2")
      .bind(messageId, sessionId)
      .first<{ seq: number }>();
    if (!row) return 0;

    const sql = inclusive
      ? "DELETE FROM messages WHERE session_id = ?1 AND seq >= ?2"
      : "DELETE FROM messages WHERE session_id = ?1 AND seq > ?2";
    const res = await this.db.prepare(sql).bind(sessionId, row.seq).run();
    await this.db
      .prepare("UPDATE sessions SET updated_at = ?1 WHERE id = ?2")
      .bind(new Date().toISOString(), sessionId)
      .run();
    return Number(res.meta?.changes ?? 0);
  }

  async getStats(): Promise<{
    totalRuns: number;
    lastModel: string;
    lastLatencyMs: number;
  }> {
    const row = await this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM messages WHERE role = 'assistant') AS total_runs,
           (SELECT model FROM messages WHERE role = 'assistant' ORDER BY created_at DESC LIMIT 1) AS last_model,
           (SELECT latency_ms FROM messages WHERE role = 'assistant' ORDER BY created_at DESC LIMIT 1) AS last_latency`,
      )
      .first<{ total_runs: number; last_model: string | null; last_latency: number | null }>();
    return {
      totalRuns: Number(row?.total_runs ?? 0),
      lastModel: row?.last_model ?? "",
      lastLatencyMs: Number(row?.last_latency ?? 0),
    };
  }
}
