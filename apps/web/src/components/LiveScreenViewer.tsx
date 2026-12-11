import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type WheelEvent,
} from "react";
import {
  connectScreenWs,
  fetchScreenShot,
  fetchScreenState,
  launchScreenBrowser,
  sendScreenInput,
} from "../api/client";
import type {
  ScreenInputCommand,
  ScreenShotResult,
  ScreenState,
  WorkerPhase,
} from "../types/vyrkyr";
import { HexInfinityCanvas } from "./HexInfinityCanvas";
import { ArrowLeftIcon, RefreshIcon } from "./Icons";

interface LiveScreenViewerProps {
  phase: WorkerPhase;
  expanded: boolean;
  onToggleExpand: () => void;
  onResumeWorker: () => void;
}

export function LiveScreenViewer({
  phase,
  expanded,
  onToggleExpand,
  onResumeWorker,
}: LiveScreenViewerProps) {
  const [state, setState] = useState<ScreenState | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | undefined>(undefined);
  const [frame, setFrame] = useState<ScreenShotResult | null>(null);
  const [urlDraft, setUrlDraft] = useState("https://mail.google.com");
  const [textDraft, setTextDraft] = useState("");
  const [busyLaunch, setBusyLaunch] = useState(false);
  const [error, setError] = useState("");
  const [clickMarker, setClickMarker] = useState<{ xPct: number; yPct: number } | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const wsHandleRef = useRef<{ send: (cmd: ScreenInputCommand) => boolean; close: () => void } | null>(
    null,
  );
  const urlFocusedRef = useRef(false);

  const refreshStateAndShot = useCallback(async (pageId?: string) => {
    try {
      const next = await fetchScreenState();
      setState(next);
      if (next.running && next.activePage) {
        const targetId = pageId || next.activePage.id;
        setSelectedPageId(targetId);
        const shot = await fetchScreenShot(targetId);
        setFrame(shot);
        if (!urlFocusedRef.current && shot.url) {
          setUrlDraft(shot.url);
        }
        setError("");
      } else {
        setFrame(null);
      }
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void refreshStateAndShot(selectedPageId);
  }, [refreshStateAndShot, selectedPageId]);

  useEffect(() => {
    if (!state?.running) {
      wsHandleRef.current?.close();
      wsHandleRef.current = null;
      return;
    }

    const handle = connectScreenWs(selectedPageId, {
      onFrame: (shot) => {
        setFrame(shot);
        setError("");
        if (!urlFocusedRef.current && shot.url) {
          setUrlDraft(shot.url);
        }
      },
      onClosed: () => {
        // Fallback polling remains cleanly available
      },
    });
    wsHandleRef.current = handle;

    return () => {
      handle.close();
      wsHandleRef.current = null;
    };
  }, [state?.running, selectedPageId]);

  const dispatchCommand = async (cmd: ScreenInputCommand) => {
    setError("");
    const withPage: ScreenInputCommand = { ...cmd, ...(selectedPageId ? { pageId: selectedPageId } : {}) };
    if (wsHandleRef.current?.send(withPage)) {
      return;
    }
    try {
      const shot = await sendScreenInput(withPage);
      setFrame(shot);
      if (!urlFocusedRef.current && shot.url) setUrlDraft(shot.url);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleLaunchBrowser = async () => {
    setBusyLaunch(true);
    setError("");
    try {
      const next = await launchScreenBrowser();
      setState(next);
      if (next.running && next.activePage) {
        setSelectedPageId(next.activePage.id);
        const shot = await fetchScreenShot(next.activePage.id);
        setFrame(shot);
      } else {
        await refreshStateAndShot();
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyLaunch(false);
    }
  };

  const mapCoords = (clientX: number, clientY: number) => {
    const img = imgRef.current;
    if (!img || !frame) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      x: relX * frame.width,
      y: relY * frame.height,
      xPct: relX * 100,
      yPct: relY * 100,
    };
  };

  const handleViewportClick = (e: MouseEvent<HTMLDivElement>) => {
    e.currentTarget.focus();
    const mapped = mapCoords(e.clientX, e.clientY);
    if (!mapped) return;
    setClickMarker({ xPct: mapped.xPct, yPct: mapped.yPct });
    setTimeout(() => setClickMarker(null), 350);
    void dispatchCommand({ kind: "click", x: mapped.x, y: mapped.y, button: "left" });
  };

  const handleViewportWheel = (e: WheelEvent<HTMLDivElement>) => {
    const mapped = mapCoords(e.clientX, e.clientY);
    if (!mapped) return;
    void dispatchCommand({
      kind: "wheel",
      x: mapped.x,
      y: mapped.y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };

  const handleViewportKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (
      [
        "Enter",
        "Backspace",
        "Tab",
        "Escape",
        "Delete",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
      ].includes(e.key)
    ) {
      e.preventDefault();
      void dispatchCommand({ kind: "key", key: e.key });
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      void dispatchCommand({ kind: "text", text: e.key });
    }
  };

  const handleNavigate = (e: FormEvent) => {
    e.preventDefault();
    if (!urlDraft.trim()) return;
    void dispatchCommand({ kind: "navigate", url: urlDraft.trim() });
  };

  const handleSendText = (e: FormEvent) => {
    e.preventDefault();
    if (!textDraft) return;
    const toSend = textDraft;
    setTextDraft("");
    void dispatchCommand({ kind: "text", text: toSend });
  };

  return (
    <section className="screen-viewer" aria-label="Live Browser Screen">
      <div className="screen-toolbar">
        <button
          type="button"
          className="action-icon-btn"
          aria-label="Browser back"
          disabled={!state?.running}
          onClick={() => void dispatchCommand({ kind: "nav", action: "back" })}
        >
          <ArrowLeftIcon />
        </button>
        <button
          type="button"
          className="action-icon-btn"
          aria-label="Reload page"
          onClick={() =>
            state?.running
              ? void dispatchCommand({ kind: "nav", action: "reload" })
              : void refreshStateAndShot(selectedPageId)
          }
        >
          <RefreshIcon />
        </button>

        <form className="screen-url-form" onSubmit={handleNavigate}>
          <input
            type="text"
            className="screen-url-input"
            aria-label="Browser address"
            value={urlDraft}
            onFocus={() => {
              urlFocusedRef.current = true;
            }}
            onBlur={() => {
              urlFocusedRef.current = false;
            }}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder="https://..."
          />
          <button type="submit" className="ghost-btn screen-go-btn" disabled={!state?.running}>
            Go
          </button>
        </form>

        <button type="button" className="ghost-btn screen-expand-btn" onClick={onToggleExpand}>
          {expanded ? "Compact" : "Expand"}
        </button>
      </div>

      {state?.pages && state.pages.length > 1 && (
        <select
          aria-label="Browser tab"
          className="text-input screen-tab-select"
          value={selectedPageId ?? state.pages[0]?.id}
          onChange={(e) => setSelectedPageId(e.target.value)}
        >
          {state.pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title || p.url}
            </option>
          ))}
        </select>
      )}

      {!state?.running || !frame ? (
        <div className="screen-standby">
          <div className="core-frame-shell">
            <div className="core-frame">
              <HexInfinityCanvas phase={phase} />
            </div>
          </div>
          <p className="screen-hint">
            Start or monitor Vyrkyr's browser directly here whenever a login, OTP, or CAPTCHA needs your input.
          </p>
          <button
            type="button"
            className="signal-btn"
            disabled={busyLaunch}
            onClick={() => void handleLaunchBrowser()}
          >
            {busyLaunch ? "Starting browser..." : "Start Browser"}
          </button>
        </div>
      ) : (
        <>
          <div
            className="screen-stage"
            tabIndex={0}
            role="application"
            aria-label="Interactive remote browser viewport. Click to interact and type."
            onClick={handleViewportClick}
            onWheel={handleViewportWheel}
            onKeyDown={handleViewportKey}
          >
            <img
              ref={imgRef}
              src={frame.image}
              alt={frame.title || "Remote browser screen"}
              className="screen-img"
              draggable={false}
            />
            {clickMarker && (
              <span
                className="screen-click-ring"
                style={{ left: `${clickMarker.xPct}%`, top: `${clickMarker.yPct}%` }}
              />
            )}
          </div>

          <form className="screen-type-bar" onSubmit={handleSendText}>
            <input
              type="text"
              className="text-input screen-type-input"
              aria-label="Type text or OTP into browser"
              placeholder="Type text or OTP..."
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
            />
            <button type="submit" className="ghost-btn" disabled={!textDraft}>
              Type
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => void dispatchCommand({ kind: "key", key: "Enter" })}
            >
              Enter
            </button>
          </form>

          {phase === "TAKEOVER_REQUIRED" && (
            <button type="button" className="signal-btn" onClick={onResumeWorker}>
              Done logging in, continue task
            </button>
          )}
        </>
      )}

      {error && (
        <div role="alert" style={{ color: "var(--err)", fontSize: "13px" }}>
          {error}
        </div>
      )}
    </section>
  );
}
