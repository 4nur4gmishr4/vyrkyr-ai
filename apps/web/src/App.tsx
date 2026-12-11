import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  checkSession,
  createSession,
  deleteSession,
  fetchSessionMessages,
  fetchSessions,
  fetchTelemetry,
  getStoredActiveSessionId,
  getStoredToken,
  loginWithCredentials,
  loginWithToken,
  logoutSession,
  registerAccount,
  renameSession,
  saveProfile,
  setStoredActiveSessionId,
  setStoredToken,
  streamVyrkyrChat,
  subscribeTelemetryWs,
} from "./api/client";
import { AuthGate } from "./components/AuthGate";
import { CommandPalette } from "./components/CommandPalette";
import { HexInfinityCanvas } from "./components/HexInfinityCanvas";
import { HistorySidebar } from "./components/HistorySidebar";
import {
  AbortSquareIcon,
  ExecuteArrowIcon,
  PanelIcon,
  PlusIcon,
  SidebarIcon,
  UserIcon,
  VyrkyrHexMark,
} from "./components/Icons";
import { InspectorDock, type InspectorTab } from "./components/InspectorDock";
import { MarkdownBody } from "./components/MarkdownBody";
import { AssistantActions, UserActions } from "./components/MessageActions";
import { OnboardingGate } from "./components/OnboardingGate";
import { ProfileModal } from "./components/ProfileModal";
import type {
  AuthSessionState,
  ChatMode,
  ChatSessionSummary,
  ChatTurnItem,
  TelemetrySnapshot,
  WorkerPhase,
} from "./types/vyrkyr";

const STARTER_TASKS = [
  {
    label: "Summarize a webpage or document",
    prompt: "Fetch and summarize the main points of https://example.com concisely.",
  },
  {
    label: "Draft or fix code & files",
    prompt: "Check my workspace files and summarize what is configured.",
  },
  {
    label: "Automate a browser task",
    prompt: "Explain what actions you can perform in the browser and how human takeover works.",
  },
];

function phaseDisplayText(phase: WorkerPhase): string {
  switch (phase) {
    case "PLANNING":
      return "Thinking";
    case "EXECUTING":
      return "Working";
    case "BROWSING":
      return "Browsing";
    case "TAKEOVER_REQUIRED":
      return "Action needed";
    case "ERROR":
      return "Stopped";
    default:
      return "Ready";
  }
}

const EMPTY_AUTH: AuthSessionState = {
  checked: false,
  authenticated: false,
  mode: "cookie",
  role: null,
  email: null,
  googleAuthEnabled: false,
  inviteRequired: false,
  user: null,
  apiKeys: { geminiConfigured: false, groqConfigured: false, cerebrasConfigured: false },
  usage: { usedToday: 0, dailyLimit: 40 },
};

function makeFreshSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `chat-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `chat-${Date.now()}`;
}

export function App() {
  const [authState, setAuthState] = useState<AuthSessionState>(EMPTY_AUTH);

  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [turns, setTurns] = useState<ChatTurnItem[]>([]);
  const [draft, setDraft] = useState("");
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [mode, setMode] = useState<ChatMode>("auto");
  const [selectedModel, setSelectedModel] = useState<string>(
    "tokenrouter/deepseek/deepseek-v4.1-flash-1017-free",
  );
  const [phase, setPhase] = useState<WorkerPhase>("IDLE");
  const [running, setRunning] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1120 : true,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [screenWide, setScreenWide] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("screen");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const runningRef = useRef(false);
  runningRef.current = running;
  const selectedModelRef = useRef(selectedModel);
  selectedModelRef.current = selectedModel;

  const userId = authState.user?.id;

  const refreshSessions = useCallback(async () => {
    try {
      const list = await fetchSessions();
      setSessions(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const loadConversation = useCallback(
    async (sessionId: string) => {
      setStoredActiveSessionId(sessionId, userId);
      setActiveSessionId(sessionId);
      setEditingUserId(null);
      try {
        const data = await fetchSessionMessages(sessionId);
        setTurns(data.messages);
      } catch {
        setTurns([]);
      }
    },
    [userId],
  );

  useEffect(() => {
    checkSession(getStoredToken())
      .then((res) => setAuthState({ checked: true, ...res }))
      .catch(() => setAuthState({ ...EMPTY_AUTH, checked: true }));
  }, []);

  useEffect(() => {
    if (!authState.authenticated) return;
    let cancelled = false;
    void (async () => {
      const list = await refreshSessions();
      if (cancelled) return;
      const stored = getStoredActiveSessionId(authState.user?.id);
      const targetId =
        stored || list[0]?.id || (authState.role === "operator" ? "cockpit-main" : makeFreshSessionId());
      await loadConversation(targetId);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState.authenticated, authState.user?.id]);

  useEffect(() => {
    if (!authState.authenticated) return;
    fetchTelemetry()
      .then((snap) => {
        setTelemetry(snap);
        if (
          snap.omniroute.models.length > 0 &&
          !snap.omniroute.models.includes(selectedModelRef.current)
        ) {
          setSelectedModel(snap.omniroute.models[0]!);
        }
      })
      .catch(() => {});

    const unsub = subscribeTelemetryWs((snap) => {
      setTelemetry(snap);
      if (!runningRef.current) {
        setPhase(snap.stats.phase);
      }
    });
    return unsub;
  }, [authState.authenticated, authState.user?.id]);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 899px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setSidebarOpen(false);
        setDrawerOpen(false);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onGlobalKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === "Escape" && running) {
        abortRef.current?.abort();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [running]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  const handleSignIn = async (
    email: string,
    password: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await loginWithCredentials({ email, password });
      if (res.ok) {
        setStoredToken("");
        const verified = await checkSession();
        setAuthState({ checked: true, ...verified });
      }
      return res;
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  };

  const handleSignUp = async (input: {
    email: string;
    password: string;
    name?: string;
    inviteCode?: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await registerAccount(input);
      if (res.ok) {
        setStoredToken("");
        const verified = await checkSession();
        setAuthState({ checked: true, ...verified });
      }
      return res;
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  };

  const handleOperatorUnlock = async (token: string): Promise<boolean> => {
    try {
      const loginRes = await loginWithToken(token);
      if (loginRes.authenticated) {
        setStoredToken("");
        const verified = await checkSession();
        setAuthState({ checked: true, ...verified });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const handleProfileSave = async (payload: {
    name?: string;
    roleFocus?: string;
    preferredLanguage?: string;
    responseStyle?: string;
    customInstructions?: string;
    onboarded?: boolean;
    apiKeys?: {
      geminiApiKey?: string;
      groqApiKey?: string;
      cerebrasApiKey?: string;
    };
  }) => {
    const updated = await saveProfile(payload);
    setAuthState((prev) => ({
      ...prev,
      user: updated.user,
      apiKeys: updated.apiKeys ?? prev.apiKeys,
      usage: updated.usage ?? prev.usage,
    }));
    fetchTelemetry()
      .then((snap) => setTelemetry(snap))
      .catch(() => {});
  };

  const handleSignOut = async () => {
    await logoutSession();
    setProfileOpen(false);
    setTurns([]);
    setSessions([]);
    setActiveSessionId("");
    setAuthState((prev) => ({
      ...EMPTY_AUTH,
      checked: true,
      googleAuthEnabled: prev.googleAuthEnabled,
      inviteRequired: prev.inviteRequired,
    }));
  };

  const handleNewChat = async () => {
    if (running) return;
    if (window.innerWidth < 900) {
      setSidebarOpen(false);
    }
    try {
      const created = await createSession();
      setSessions((prev) => [created, ...prev]);
      setTurns([]);
      setEditingUserId(null);
      setStoredActiveSessionId(created.id, userId);
      setActiveSessionId(created.id);
    } catch {
      const fallbackId = makeFreshSessionId();
      setTurns([]);
      setStoredActiveSessionId(fallbackId, userId);
      setActiveSessionId(fallbackId);
    }
  };

  const handleSelectSession = (id: string) => {
    if (running || id === activeSessionId) return;
    void loadConversation(id);
    if (window.innerWidth < 900) {
      setSidebarOpen(false);
    }
  };

  const handleRenameSession = async (id: string, title: string) => {
    try {
      const updated = await renameSession(id, title);
      setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    } catch {
      // Ignore transient failure
    }
  };

  const handleDeleteSession = async (id: string) => {
    if (running) return;
    await deleteSession(id);
    const remaining = sessions.filter((s) => s.id !== id);
    setSessions(remaining);
    if (id === activeSessionId) {
      if (remaining[0]) {
        void loadConversation(remaining[0].id);
      } else {
        const nextEmpty = authState.role === "operator" ? "cockpit-main" : makeFreshSessionId();
        setTurns([]);
        setStoredActiveSessionId(nextEmpty, userId);
        setActiveSessionId(nextEmpty);
      }
    }
  };

  const executePrompt = async (
    promptText: string,
    opts?: {
      replaceFromMessageId?: string;
      reuseLastUser?: boolean;
      baseTurns?: ChatTurnItem[];
    },
  ) => {
    const clean = promptText.trim();
    if (!clean || running) return;

    const baseTurns = opts?.baseTurns ?? turns;
    let currentUserId = `u_${Date.now()}`;
    let currentAssistantId = `a_${Date.now()}`;
    const targetSessionId =
      activeSessionId || (authState.role === "operator" ? "cockpit-main" : makeFreshSessionId());

    setDraft("");
    setEditingUserId(null);
    setRunning(true);
    setPhase("PLANNING");

    if (opts?.reuseLastUser) {
      setTurns([
        ...baseTurns,
        { id: currentAssistantId, role: "assistant", content: "", tools: [] },
      ]);
    } else {
      setTurns([
        ...baseTurns,
        { id: currentUserId, role: "user", content: clean },
        { id: currentAssistantId, role: "assistant", content: "", tools: [] },
      ]);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamVyrkyrChat(
        {
          message: clean,
          sessionId: targetSessionId,
          model: selectedModel,
          mode,
          ...(opts?.replaceFromMessageId
            ? { replaceFromMessageId: opts.replaceFromMessageId }
            : {}),
          ...(opts?.reuseLastUser ? { reuseLastUser: true } : {}),
          signal: controller.signal,
        },
        (ev) => {
          if (ev.type === "meta") {
            const prevUserId = currentUserId;
            const prevAssistantId = currentAssistantId;
            const nextUserId = ev.userMessageId ?? prevUserId;
            const nextAssistantId = ev.assistantMessageId ?? prevAssistantId;
            currentUserId = nextUserId;
            currentAssistantId = nextAssistantId;
            setTurns((prev) =>
              prev.map((t) => {
                if (!opts?.reuseLastUser && t.id === prevUserId) {
                  return { ...t, id: nextUserId };
                }
                if (t.id === prevAssistantId) {
                  return { ...t, id: nextAssistantId, route: ev.route, model: ev.model };
                }
                return t;
              }),
            );
          } else if (ev.type === "phase") {
            const targetId = currentAssistantId;
            setPhase(ev.phase);
            if (ev.phase === "TAKEOVER_REQUIRED") {
              setTurns((prev) =>
                prev.map((t) => (t.id === targetId ? { ...t, takeoverRequired: true } : t)),
              );
            }
          } else if (ev.type === "heartbeat") {
            const targetId = currentAssistantId;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === targetId
                  ? { ...t, elapsedMs: ev.elapsedMs, statusDetail: ev.detail }
                  : t,
              ),
            );
          } else if (ev.type === "delta") {
            const targetId = currentAssistantId;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === targetId ? { ...t, content: t.content + ev.delta } : t,
              ),
            );
          } else if (ev.type === "tool_call") {
            const targetId = currentAssistantId;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === targetId
                  ? {
                      ...t,
                      tools: [
                        ...(t.tools ?? []),
                        { id: ev.id, name: ev.name, arguments: ev.arguments },
                      ],
                    }
                  : t,
              ),
            );
          } else if (ev.type === "usage") {
            const targetId = currentAssistantId;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === targetId
                  ? {
                      ...t,
                      tokens: {
                        prompt: ev.usage.promptTokens,
                        completion: ev.usage.completionTokens,
                        total: ev.usage.totalTokens,
                      },
                    }
                  : t,
              ),
            );
          } else if (ev.type === "error") {
            const targetId = currentAssistantId;
            setPhase("ERROR");
            setTurns((prev) =>
              prev.map((t) => (t.id === targetId ? { ...t, error: ev.message } : t)),
            );
          } else if (ev.type === "done") {
            const targetId = currentAssistantId;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === targetId ? { ...t, latencyMs: ev.latencyMs } : t,
              ),
            );
          }
        },
      );
    } catch (err) {
      const msg = controller.signal.aborted ? "Stopped." : String(err);
      setPhase(controller.signal.aborted ? "IDLE" : "ERROR");
      setTurns((prev) =>
        prev.map((t) => (t.id === currentAssistantId ? { ...t, error: msg } : t)),
      );
    } finally {
      abortRef.current = null;
      setRunning(false);
      setPhase((prev) => (prev === "TAKEOVER_REQUIRED" || prev === "ERROR" ? prev : "IDLE"));
      void refreshSessions();
      fetchTelemetry().then(setTelemetry).catch(() => {});
      checkSession(getStoredToken())
        .then((res) => setAuthState({ checked: true, ...res }))
        .catch(() => {});
    }
  };

  const handleRegenerateTurn = (assistantTurnId: string) => {
    if (running) return;
    const idx = turns.findIndex((t) => t.id === assistantTurnId);
    if (idx <= 0) return;
    let userIdx = -1;
    for (let i = idx - 1; i >= 0; i--) {
      if (turns[i]?.role === "user") {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1) return;
    const promptToRetry = turns[userIdx]!.content;
    const trimmedTurns = turns.slice(0, idx);
    void executePrompt(promptToRetry, {
      replaceFromMessageId: assistantTurnId,
      reuseLastUser: true,
      baseTurns: trimmedTurns,
    });
  };

  const handleSaveEditTurn = (userTurnId: string) => {
    if (running) return;
    const clean = editDraft.trim();
    if (!clean) return;
    const idx = turns.findIndex((t) => t.id === userTurnId);
    if (idx === -1) return;
    const prefixTurns = turns.slice(0, idx);
    void executePrompt(clean, {
      replaceFromMessageId: userTurnId,
      baseTurns: prefixTurns,
    });
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void executePrompt(draft);
    }
  };

  if (!authState.checked) {
    return (
      <main className="center-stage">
        <div className="state-pill">
          <span className="state-hex" />
          <span>Loading...</span>
        </div>
      </main>
    );
  }

  if (!authState.authenticated) {
    return (
      <AuthGate
        googleAuthEnabled={authState.googleAuthEnabled}
        inviteRequired={authState.inviteRequired}
        onSignIn={handleSignIn}
        onSignUp={handleSignUp}
        onOperatorUnlock={handleOperatorUnlock}
      />
    );
  }

  if (authState.user && !authState.user.onboarded) {
    return (
      <OnboardingGate
        user={authState.user}
        onComplete={(payload) => handleProfileSave(payload)}
        onSignOut={handleSignOut}
      />
    );
  }

  const modelOptions =
    telemetry?.omniroute.modelOptions && telemetry.omniroute.modelOptions.length > 0
      ? telemetry.omniroute.modelOptions
      : (telemetry?.omniroute.models ?? [selectedModel]).map((id) => ({ id, label: id }));

  const activeProvidersCount =
    (telemetry?.openclaw.online ? 1 : 0) +
    (telemetry?.omniroute.online ? 1 : 0) +
    (telemetry?.providers?.filter((p) => p.configured).length ?? 0);

  const isEmpty = turns.length === 0;

  const composerElement = (
    <div className={isEmpty ? "composer-dock composer-dock-centered" : "composer-dock"}>
      <div className="composer-frame">
        <div className="composer-inner">
          <textarea
            className="composer-input"
            aria-label="Message Vyrkyr"
            placeholder="Message Vyrkyr..."
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            rows={isEmpty ? 2 : 1}
          />
          <div className="composer-footer">
            <select
              aria-label="Execution mode"
              className="mode-select"
              value={mode}
              onChange={(e) => setMode(e.target.value as ChatMode)}
            >
              <option value="auto">Auto</option>
              <option value="openclaw">Browser + OS</option>
              <option value="direct">Fast Chat</option>
            </select>

            {running ? (
              <button
                type="button"
                className="stop-btn"
                onClick={() => abortRef.current?.abort()}
                aria-label="Stop"
              >
                <AbortSquareIcon />
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                disabled={!draft.trim()}
                onClick={() => void executePrompt(draft)}
                aria-label="Send message"
              >
                <ExecuteArrowIcon />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <button
            type="button"
            className="ghost-btn icon-only-btn"
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((prev) => !prev)}
            aria-label="Toggle history sidebar"
          >
            <SidebarIcon />
          </button>
          <VyrkyrHexMark />
          <h1 className="brand-title">Vyrkyr</h1>
          <div className="state-pill" data-phase={phase}>
            <span className="state-hex" />
            <span>{phaseDisplayText(phase)}</span>
          </div>
        </div>

        <div className="topbar-actions">
          {!isEmpty && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => void handleNewChat()}
              aria-label="New chat"
            >
              <PlusIcon />
              <span className="drawer-label">New chat</span>
            </button>
          )}

          <select
            aria-label="Select model"
            className="model-select"
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
          >
            {modelOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="ghost-btn"
            aria-pressed={drawerOpen}
            onClick={() => setDrawerOpen((prev) => !prev)}
            aria-label="Toggle workspace panel"
          >
            <PanelIcon />
            <span className="drawer-label">Workspace</span>
          </button>

          {authState.mode !== "open" && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setProfileOpen(true)}
              aria-label="Account profile"
            >
              <UserIcon />
              <span className="drawer-label">
                {authState.user?.name || "Account"}
              </span>
            </button>
          )}
        </div>
      </header>

      <main
        className="workspace-body"
        data-sidebar={sidebarOpen ? "open" : "closed"}
        data-drawer={drawerOpen ? "open" : "closed"}
        data-screen-wide={drawerOpen && inspectorTab === "screen" && screenWide ? "true" : "false"}
      >
        {sidebarOpen && (
          <HistorySidebar
            sessions={sessions}
            activeSessionId={activeSessionId}
            onSelectSession={handleSelectSession}
            onNewChat={() => void handleNewChat()}
            onRenameSession={handleRenameSession}
            onDeleteSession={handleDeleteSession}
            activeProvidersCount={activeProvidersCount}
            user={authState.user}
            role={authState.role}
            usage={authState.usage}
            onOpenProfile={() => setProfileOpen(true)}
          />
        )}

        <section className="chat-column" data-empty={isEmpty ? "true" : "false"} aria-label="Chat">
          {isEmpty ? (
            <div className="empty-stage">
              <div className="empty-inner">
                <div className="empty-core">
                  <HexInfinityCanvas phase={phase} />
                </div>
                <h2 className="empty-heading">
                  {authState.role === "user" && authState.user?.name
                    ? `What needs doing, ${authState.user.name}?`
                    : "What needs doing?"}
                </h2>
                {composerElement}
                <div className="starter-row">
                  {STARTER_TASKS.map((task) => (
                    <button
                      key={task.label}
                      type="button"
                      className="starter-chip"
                      onClick={() => void executePrompt(task.prompt)}
                    >
                      {task.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="thread-scroll">
                <div className="thread-inner">
                  {turns.map((turn, idx) => {
                    const isLast = idx === turns.length - 1;
                    if (turn.role === "user") {
                      const isEditing = editingUserId === turn.id;
                      return (
                        <div key={turn.id} className="msg-user-block">
                          {isEditing ? (
                            <div className="msg-edit-box">
                              <textarea
                                className="msg-edit-textarea"
                                aria-label="Edit message"
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                rows={3}
                                autoFocus
                              />
                              <div className="msg-edit-actions">
                                <button
                                  type="button"
                                  className="ghost-btn"
                                  onClick={() => setEditingUserId(null)}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="signal-btn msg-edit-save"
                                  disabled={!editDraft.trim()}
                                  onClick={() => handleSaveEditTurn(turn.id)}
                                >
                                  Save & Send
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="msg-user-wrap">
                                <div className="msg-user-shell">
                                  <div className="msg-user">{turn.content}</div>
                                </div>
                              </div>
                              <UserActions
                                content={turn.content}
                                disabled={running}
                                onStartEdit={() => {
                                  setEditingUserId(turn.id);
                                  setEditDraft(turn.content);
                                }}
                              />
                            </>
                          )}
                        </div>
                      );
                    }

                    const stepCount = turn.tools?.length ?? 0;
                    const showActivity = (isLast && running) || stepCount > 0;
                    const showActions = !(isLast && running) && (Boolean(turn.content) || Boolean(turn.error));

                    return (
                      <article key={turn.id} className="msg-assistant">
                        {showActivity && (
                          <details className="activity-disclosure">
                            <summary className="activity-summary">
                              <span className="state-hex" />
                              <span>
                                {isLast && running
                                  ? `${phaseDisplayText(phase)}${
                                      turn.elapsedMs
                                        ? ` · ${Math.floor(turn.elapsedMs / 1000)}s`
                                        : "..."
                                    }${turn.statusDetail ? ` (${turn.statusDetail})` : ""}`
                                  : `${stepCount} ${stepCount === 1 ? "step" : "steps"}`}
                              </span>
                            </summary>
                            {stepCount > 0 && (
                              <div className="activity-steps">
                                {turn.tools?.map((tool) => (
                                  <div key={tool.id}>
                                    {tool.name} {tool.arguments}
                                  </div>
                                ))}
                              </div>
                            )}
                          </details>
                        )}

                        {turn.takeoverRequired && (
                          <div className="takeover-banner" role="alert">
                            <span>Paused for login, OTP, or verification.</span>
                            <button
                              type="button"
                              className="ghost-btn"
                              onClick={() => {
                                setInspectorTab("screen");
                                setDrawerOpen(true);
                              }}
                            >
                              Open Screen
                            </button>
                          </div>
                        )}

                        {turn.content ? <MarkdownBody text={turn.content} /> : null}

                        {turn.error && (
                          <div role="alert" style={{ color: "var(--err)", fontSize: "14px" }}>
                            {turn.error}
                          </div>
                        )}

                        {showActions && (
                          <AssistantActions
                            turn={turn}
                            disabled={running}
                            onRegenerate={handleRegenerateTurn}
                            onRefine={(inst) => void executePrompt(inst)}
                          />
                        )}
                      </article>
                    );
                  })}
                  <div ref={threadEndRef} />
                </div>
              </div>
              {composerElement}
            </>
          )}
        </section>

        {drawerOpen && (
          <InspectorDock
            activeTab={inspectorTab}
            onSelectTab={setInspectorTab}
            phase={phase}
            telemetry={telemetry}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            onQuickAction={(p) => void executePrompt(p)}
            screenWide={screenWide}
            onToggleScreenWide={() => setScreenWide((prev) => !prev)}
          />
        )}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onClearSession={() => void handleNewChat()}
        onOpenDrawerTab={(tab) => {
          setInspectorTab(tab);
          setDrawerOpen(true);
        }}
        onSwitchMode={setMode}
      />

      {authState.user && (
        <ProfileModal
          open={profileOpen}
          role={authState.role}
          user={authState.user}
          apiKeys={authState.apiKeys}
          usage={authState.usage}
          onClose={() => setProfileOpen(false)}
          onSave={handleProfileSave}
          onSignOut={handleSignOut}
        />
      )}
    </div>
  );
}

export default App;
