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

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string | null;
  googleSub: string | null;
  name: string;
  roleFocus: string;
  preferredLanguage: string;
  responseStyle: string;
  customInstructions: string;
  apiKeysEnc: string | null;
  onboarded: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  roleFocus: string;
  preferredLanguage: string;
  responseStyle: string;
  customInstructions: string;
  onboarded: boolean;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string | null;
  google_sub: string | null;
  name: string;
  role_focus: string;
  preferred_language: string;
  response_style: string;
  custom_instructions: string;
  api_keys_enc: string | null;
  onboarded: number;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  id: string;
  user_id?: string;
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

export class SessionOwnershipError extends Error {
  constructor() {
    super("Session belongs to another account");
  }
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

export function utcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    googleSub: row.google_sub,
    name: row.name,
    roleFocus: row.role_focus,
    preferredLanguage: row.preferred_language,
    responseStyle: row.response_style,
    customInstructions: row.custom_instructions,
    apiKeysEnc: row.api_keys_enc,
    onboarded: row.onboarded === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toPublicProfile(user: UserRecord): UserProfile {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roleFocus: user.roleFocus,
    preferredLanguage: user.preferredLanguage,
    responseStyle: user.responseStyle,
    customInstructions: user.customInstructions,
    onboarded: user.onboarded,
  };
}

/** Cloudflare D1 prepared-statement store for isolated user profiles, usage quotas, and chats. */
export class D1ChatStore {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const clean = email.trim().toLowerCase();
    const row = await this.db
      .prepare("SELECT * FROM users WHERE email = ?1")
      .bind(clean)
      .first<UserRow>();
    return row ? mapUserRow(row) : null;
  }

  async getUserById(userId: string): Promise<UserRecord | null> {
    const row = await this.db
      .prepare("SELECT * FROM users WHERE id = ?1")
      .bind(userId)
      .first<UserRow>();
    return row ? mapUserRow(row) : null;
  }

  async createUser(input: {
    email: string;
    passwordHash: string | null;
    googleSub?: string | null;
    name?: string;
    onboarded?: boolean;
  }): Promise<UserRecord> {
    const id = `usr-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const cleanEmail = input.email.trim().toLowerCase();
    const cleanName = input.name?.trim().slice(0, 80) ?? "";

    await this.db
      .prepare(
        `INSERT INTO users (
           id, email, password_hash, google_sub, name, role_focus, preferred_language,
           response_style, custom_instructions, api_keys_enc, onboarded, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'general', 'English', 'direct', '', NULL, ?6, ?7, ?8)`,
      )
      .bind(
        id,
        cleanEmail,
        input.passwordHash,
        input.googleSub ?? null,
        cleanName,
        input.onboarded ? 1 : 0,
        now,
        now,
      )
      .run();

    const created = await this.getUserById(id);
    if (!created) throw new Error("Failed reading created user");
    return created;
  }

  async upsertGoogleUser(input: {
    email: string;
    googleSub: string;
    name?: string;
  }): Promise<UserRecord> {
    const existing = await this.getUserByEmail(input.email);
    if (existing) {
      if (!existing.googleSub || (!existing.name && input.name)) {
        const now = new Date().toISOString();
        await this.db
          .prepare(
            "UPDATE users SET google_sub = COALESCE(google_sub, ?1), name = CASE WHEN name = '' THEN ?2 ELSE name END, updated_at = ?3 WHERE id = ?4",
          )
          .bind(input.googleSub, input.name?.trim().slice(0, 80) ?? "", now, existing.id)
          .run();
        const refreshed = await this.getUserById(existing.id);
        if (refreshed) return refreshed;
      }
      return existing;
    }

    return this.createUser({
      email: input.email,
      passwordHash: null,
      googleSub: input.googleSub,
      name: input.name,
      onboarded: false,
    });
  }

  async updateUserProfile(
    userId: string,
    patch: {
      name?: string;
      roleFocus?: string;
      preferredLanguage?: string;
      responseStyle?: string;
      customInstructions?: string;
      onboarded?: boolean;
      apiKeysEnc?: string | null;
    },
  ): Promise<UserRecord | null> {
    const existing = await this.getUserById(userId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const name = patch.name !== undefined ? patch.name.trim().slice(0, 80) : existing.name;
    const roleFocus =
      patch.roleFocus !== undefined ? patch.roleFocus.trim().slice(0, 40) : existing.roleFocus;
    const preferredLanguage =
      patch.preferredLanguage !== undefined
        ? patch.preferredLanguage.trim().slice(0, 40)
        : existing.preferredLanguage;
    const responseStyle =
      patch.responseStyle !== undefined
        ? patch.responseStyle.trim().slice(0, 40)
        : existing.responseStyle;
    const customInstructions =
      patch.customInstructions !== undefined
        ? patch.customInstructions.trim().slice(0, 1200)
        : existing.customInstructions;
    const onboarded = patch.onboarded !== undefined ? (patch.onboarded ? 1 : 0) : existing.onboarded ? 1 : 0;
    const apiKeysEnc = patch.apiKeysEnc !== undefined ? patch.apiKeysEnc : existing.apiKeysEnc;

    await this.db
      .prepare(
        `UPDATE users SET
           name = ?1,
           role_focus = ?2,
           preferred_language = ?3,
           response_style = ?4,
           custom_instructions = ?5,
           api_keys_enc = ?6,
           onboarded = ?7,
           updated_at = ?8
         WHERE id = ?9`,
      )
      .bind(
        name,
        roleFocus,
        preferredLanguage,
        responseStyle,
        customInstructions,
        apiKeysEnc,
        onboarded,
        now,
        userId,
      )
      .run();

    return this.getUserById(userId);
  }

  async getDailyUsage(userId: string, dayKey = utcDayKey()): Promise<number> {
    const row = await this.db
      .prepare("SELECT count FROM daily_usage WHERE user_id = ?1 AND day_key = ?2")
      .bind(userId, dayKey)
      .first<{ count: number }>();
    return Number(row?.count ?? 0);
  }

  async incrementDailyUsage(userId: string, dayKey = utcDayKey()): Promise<number> {
    await this.db
      .prepare(
        `INSERT INTO daily_usage (user_id, day_key, count) VALUES (?1, ?2, 1)
         ON CONFLICT(user_id, day_key) DO UPDATE SET count = count + 1`,
      )
      .bind(userId, dayKey)
      .run();
    return this.getDailyUsage(userId, dayKey);
  }

  async ensureSession(
    sessionId: string,
    userId: string,
    title = "New conversation",
  ): Promise<ChatSessionSummary> {
    const ownerRow = await this.db
      .prepare("SELECT id, user_id FROM sessions WHERE id = ?1")
      .bind(sessionId)
      .first<{ id: string; user_id: string }>();

    if (ownerRow) {
      if (ownerRow.user_id !== userId) {
        throw new SessionOwnershipError();
      }
      const existing = await this.getSession(sessionId, userId);
      if (existing) return existing;
    }

    const now = new Date().toISOString();
    await this.db
      .prepare(
        "INSERT OR IGNORE INTO sessions (id, user_id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      )
      .bind(sessionId, userId, title, now, now)
      .run();

    const created = await this.getSession(sessionId, userId);
    if (!created) {
      throw new SessionOwnershipError();
    }
    return created;
  }

  async createSession(
    userId: string,
    title?: string,
    requestedId?: string,
  ): Promise<ChatSessionSummary> {
    const id = requestedId?.trim() || `chat-${crypto.randomUUID().slice(0, 12)}`;
    const cleanTitle = title?.trim() || "New conversation";
    return this.ensureSession(id, userId, cleanTitle);
  }

  async getSession(sessionId: string, userId: string): Promise<ChatSessionSummary | null> {
    const row = await this.db
      .prepare(
        `SELECT s.id, s.title, s.created_at, s.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT m2.content FROM messages m2 WHERE m2.session_id = s.id ORDER BY m2.seq DESC LIMIT 1) AS last_preview
         FROM sessions s WHERE s.id = ?1 AND s.user_id = ?2`,
      )
      .bind(sessionId, userId)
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

  async listSessions(userId: string, limit = 50): Promise<ChatSessionSummary[]> {
    const res = await this.db
      .prepare(
        `SELECT s.id, s.title, s.created_at, s.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT m2.content FROM messages m2 WHERE m2.session_id = s.id ORDER BY m2.seq DESC LIMIT 1) AS last_preview
         FROM sessions s
         WHERE s.user_id = ?1
         ORDER BY s.updated_at DESC
         LIMIT ?2`,
      )
      .bind(userId, limit)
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

  async renameSession(
    sessionId: string,
    userId: string,
    title: string,
  ): Promise<ChatSessionSummary | null> {
    const cleanTitle = title.trim().slice(0, 80);
    if (!cleanTitle) return null;
    const now = new Date().toISOString();
    const res = await this.db
      .prepare("UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4")
      .bind(cleanTitle, now, sessionId, userId)
      .run();
    if ((res.meta?.changes ?? 0) === 0) return null;
    return this.getSession(sessionId, userId);
  }

  async deleteSession(sessionId: string, userId: string): Promise<boolean> {
    const own = await this.getSession(sessionId, userId);
    if (!own) return false;
    await this.db.prepare("DELETE FROM messages WHERE session_id = ?1").bind(sessionId).run();
    const res = await this.db
      .prepare("DELETE FROM sessions WHERE id = ?1 AND user_id = ?2")
      .bind(sessionId, userId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async getMessages(sessionId: string, userId: string): Promise<StoredMessage[]> {
    const own = await this.getSession(sessionId, userId);
    if (!own) return [];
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

  async appendMessage(
    sessionId: string,
    userId: string,
    input: AppendMessageInput,
  ): Promise<StoredMessage> {
    const session = await this.ensureSession(sessionId, userId);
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
      .prepare("UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4")
      .bind(
        shouldAutoTitle ? deriveSessionTitle(input.content) : session.title,
        now,
        sessionId,
        userId,
      )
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
    userId: string,
    messageId: string,
    inclusive = true,
  ): Promise<number> {
    const own = await this.getSession(sessionId, userId);
    if (!own) return 0;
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
      .prepare("UPDATE sessions SET updated_at = ?1 WHERE id = ?2 AND user_id = ?3")
      .bind(new Date().toISOString(), sessionId, userId)
      .run();
    return Number(res.meta?.changes ?? 0);
  }

  async getStats(userId: string): Promise<{
    totalRuns: number;
    lastModel: string;
    lastLatencyMs: number;
  }> {
    const row = await this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM messages m INNER JOIN sessions s ON s.id = m.session_id WHERE s.user_id = ?1 AND m.role = 'assistant') AS total_runs,
           (SELECT m.model FROM messages m INNER JOIN sessions s ON s.id = m.session_id WHERE s.user_id = ?1 AND m.role = 'assistant' ORDER BY m.created_at DESC LIMIT 1) AS last_model,
           (SELECT m.latency_ms FROM messages m INNER JOIN sessions s ON s.id = m.session_id WHERE s.user_id = ?1 AND m.role = 'assistant' ORDER BY m.created_at DESC LIMIT 1) AS last_latency`,
      )
      .bind(userId)
      .first<{ total_runs: number; last_model: string | null; last_latency: number | null }>();
    return {
      totalRuns: Number(row?.total_runs ?? 0),
      lastModel: row?.last_model ?? "",
      lastLatencyMs: Number(row?.last_latency ?? 0),
    };
  }
}
