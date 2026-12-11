import { useEffect, useState } from "react";
import { fetchWorkspaceFile, fetchWorkspaceFiles } from "../api/client";
import type { TelemetrySnapshot, WorkerPhase, WorkspaceEntry } from "../types/vyrkyr";
import { LiveScreenViewer } from "./LiveScreenViewer";

export type InspectorTab = "screen" | "files" | "status";

interface InspectorDockProps {
  activeTab: InspectorTab;
  onSelectTab: (tab: InspectorTab) => void;
  phase: WorkerPhase;
  telemetry: TelemetrySnapshot | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  onQuickAction: (prompt: string) => void;
  screenWide: boolean;
  onToggleScreenWide: () => void;
}

export function InspectorDock({
  activeTab,
  onSelectTab,
  phase,
  telemetry,
  selectedModel,
  onSelectModel,
  onQuickAction,
  screenWide,
  onToggleScreenWide,
}: InspectorDockProps) {
  const [files, setFiles] = useState<WorkspaceEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>("");
  const [fileContent, setFileContent] = useState<string>("");
  const [fileError, setFileError] = useState<string>("");

  useEffect(() => {
    if (activeTab !== "files") return;
    let cancelled = false;
    fetchWorkspaceFiles()
      .then((entries) => {
        if (cancelled) return;
        setFiles(entries);
        if (!selectedFile && entries[0]) {
          setSelectedFile(entries[0].path);
        }
      })
      .catch((err) => {
        if (!cancelled) setFileError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedFile]);

  useEffect(() => {
    if (activeTab !== "files" || !selectedFile) return;
    let cancelled = false;
    setFileError("");
    fetchWorkspaceFile(selectedFile)
      .then((res) => {
        if (!cancelled) setFileContent(res.content);
      })
      .catch((err) => {
        if (!cancelled) setFileError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedFile]);

  const modelOptions =
    telemetry?.omniroute.modelOptions && telemetry.omniroute.modelOptions.length > 0
      ? telemetry.omniroute.modelOptions
      : (telemetry?.omniroute.models ?? [selectedModel]).map((id) => ({ id, label: id }));

  const directProviders = (telemetry?.providers ?? []).filter((p) => p.configured);

  return (
    <aside className="drawer-column" aria-label="Workspace Drawer">
      <div className="tab-bar" role="tablist" aria-label="Workspace panels">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "screen"}
          className="tab-btn"
          onClick={() => onSelectTab("screen")}
        >
          Screen
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          className="tab-btn"
          onClick={() => onSelectTab("files")}
        >
          Files
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "status"}
          className="tab-btn"
          onClick={() => onSelectTab("status")}
        >
          Status
        </button>
      </div>

      <div className="drawer-scroll">
        {activeTab === "screen" && (
          <LiveScreenViewer
            phase={phase}
            expanded={screenWide}
            onToggleExpand={onToggleScreenWide}
            onResumeWorker={() =>
              onQuickAction("Verification completed on the live browser screen. Continue the task.")
            }
          />
        )}

        {activeTab === "files" && (
          <section aria-label="Workspace Files">
            <h2 className="section-heading">Files</h2>
            {fileError && (
              <div role="alert" style={{ color: "var(--err)", fontSize: "13px", marginTop: "8px" }}>
                {fileError}
              </div>
            )}
            <div className="file-list" style={{ marginTop: "10px" }}>
              {files.length === 0 ? (
                <div style={{ padding: "12px 0", fontSize: "13px", color: "var(--ink-muted)" }}>
                  No files yet.
                </div>
              ) : (
                files.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    className="file-item"
                    aria-current={selectedFile === entry.path ? "true" : undefined}
                    onClick={() => setSelectedFile(entry.path)}
                  >
                    <span>{entry.path}</span>
                    <span style={{ color: "var(--ink-muted)" }}>{entry.sizeBytes} B</span>
                  </button>
                ))
              )}
            </div>
            {fileContent && (
              <pre className="file-preview" style={{ marginTop: "12px" }}>
                {fileContent}
              </pre>
            )}
          </section>
        )}

        {activeTab === "status" && (
          <section aria-label="System Status">
            <h2 className="section-heading">Connections</h2>
            <div className="ledger-table" style={{ marginTop: "10px" }}>
              <div className="ledger-row">
                <span className="ledger-label">Worker Agent</span>
                <span className="ledger-val">
                  <span
                    className="status-dot-static"
                    data-ok={telemetry?.openclaw.online ? "true" : "false"}
                  />
                  {telemetry?.openclaw.online ? "Online" : "Standby"}
                </span>
              </div>
              <div className="ledger-row">
                <span className="ledger-label">Model Router</span>
                <span className="ledger-val">
                  <span
                    className="status-dot-static"
                    data-ok={telemetry?.omniroute.online ? "true" : "false"}
                  />
                  {telemetry?.omniroute.online ? "Connected" : "Standby"}
                </span>
              </div>
              {directProviders.map((prov) => (
                <div key={prov.id} className="ledger-row">
                  <span className="ledger-label">{prov.label}</span>
                  <span className="ledger-val">
                    <span className="status-dot-static" data-ok="true" />
                    Direct
                  </span>
                </div>
              ))}
              <div className="ledger-row">
                <span className="ledger-label">Telegram</span>
                <span className="ledger-val">
                  <span
                    className="status-dot-static"
                    data-ok={telemetry?.channels.telegramConfigured ? "true" : "false"}
                    data-warn={!telemetry?.channels.telegramConfigured ? "true" : "false"}
                  />
                  {telemetry?.channels.telegramConfigured ? "Connected" : "Not linked"}
                </span>
              </div>
              <div className="ledger-row">
                <span className="ledger-label">Session Usage</span>
                <span className="ledger-val">
                  {((telemetry?.stats.totalPromptTokens ?? 0) +
                    (telemetry?.stats.totalCompletionTokens ?? 0)).toLocaleString()}{" "}
                  tokens
                </span>
              </div>
            </div>

            <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "8px" }}>
              <label htmlFor="drawer-model-select" className="section-heading">
                Active Model
              </label>
              <select
                id="drawer-model-select"
                className="text-input"
                value={selectedModel}
                onChange={(e) => onSelectModel(e.target.value)}
              >
                {modelOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
