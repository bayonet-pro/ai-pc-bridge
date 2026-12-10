import { useEffect, useState } from "react";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import type { ActionResult, DesktopSnapshot } from "../../shared/ipc";
import { MODE_LABELS } from "../../shared/locale";
import {
  formatTime,
  modeDescription,
  riskLabel,
  stepStatusClass,
  stepStatusLabel,
  uiText,
} from "../labels";

const MODES: readonly PermissionMode[] = ["readonly", "assist", "auto"];

interface PanelProps {
  snapshot: DesktopSnapshot;
}

export function Panel({ snapshot }: PanelProps) {
  const [message, setMessage] = useState<string>("");
  const [tab, setTab] = useState<"steps" | "audit">("steps");
  const locale = snapshot.locale ?? "zh";
  const text = uiText(locale);

  useEffect(() => {
    if (message === "") {
      return;
    }
    const timer = setTimeout(() => setMessage(""), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  const report = (result: ActionResult, fallback: string): void => {
    setMessage(result.ok ? (result.message ?? fallback) : `${text.failed}: ${result.message ?? text.unknownError}`);
  };

  const handleAddDirectory = async (): Promise<void> => {
    const dir = await window.bridge.pickDirectory();
    if (!dir) {
      return;
    }
    report(await window.bridge.addWhitelist(dir), text.addDirectoryToast(dir));
  };

  return (
    <div className="panel">
      <header className="panel-head">
        <div>
          <h1>{text.panelTitle}</h1>
          <p className="sub">
            <span className={`dot dot-${snapshot.status}`} />
            {text.status[snapshot.status]}
            {snapshot.statusMessage ? ` · ${snapshot.statusMessage}` : ""}
          </p>
        </div>
        <div className="head-actions">
          {snapshot.emergency.triggered ? (
            <button
              type="button"
              className="btn"
              onClick={() => void window.bridge.emergencyReset().then((r) => report(r, text.emergencyResetToast))}
            >
              {text.emergencyReset}
            </button>
          ) : (
            <button
              type="button"
              className="btn danger"
              onClick={() => void window.bridge.emergencyStop().then((r) => report(r, text.emergencyStopToast))}
            >
              {text.emergencyStop}
            </button>
          )}
        </div>
      </header>

      {message ? (
        <p className="message toast" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}

      <section className="card">
        <h2>{text.permissionTitle}</h2>
        <div className="mode-row">
          {MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className={`mode ${snapshot.mode === mode ? "active" : ""}`}
              onClick={() => void window.bridge.setMode(mode).then((r) => report(r, text.switchedToast(MODE_LABELS[locale][mode])))}
            >
              <strong>{MODE_LABELS[locale][mode]}</strong>
              <span>{modeDescription(locale, mode)}</span>
            </button>
          ))}
        </div>
        <div className={`setting-row${snapshot.autoApproveHighRisk ? " danger-on" : ""}`}>
          <div className="setting-text">
            <strong>
              {text.bypassTitle}
              <span className={`badge ${snapshot.autoApproveHighRisk ? "badge-danger" : ""}`}>
                {snapshot.autoApproveHighRisk ? text.bypassOn : text.bypassOff}
              </span>
            </strong>
            <p className={`hint${snapshot.autoApproveHighRisk ? " warn" : ""}`}>{text.bypassHint}</p>
          </div>
          <button
            type="button"
            className={`btn${snapshot.autoApproveHighRisk ? " danger" : ""}`}
            onClick={() =>
              void window.bridge
                .setAutoApproveHighRisk(!snapshot.autoApproveHighRisk)
                .then((r) => report(r, snapshot.autoApproveHighRisk ? text.bypassOff : text.bypassOn))
            }
          >
            {snapshot.autoApproveHighRisk ? text.bypassDisable : text.bypassEnable}
          </button>
        </div>
        <p className="hint">
          {text.hotkeyPrefix}
          <code>{snapshot.hotkey.accelerator}</code>
          {snapshot.hotkey.registered ? "" : text.hotkeyUnregistered(snapshot.hotkey.message ?? text.unknownError)}
        </p>
      </section>

      <div className="grid">
        <section className="card">
          <h2>{text.pairingTitle}</h2>
          <dl className="kv">
            <div>
              <dt>{text.gatewayPort}</dt>
              <dd>{snapshot.runtime ? snapshot.runtime.port : "—"}</dd>
            </div>
            <div>
              <dt>{text.extensionStatus}</dt>
              <dd>{snapshot.extensionOnline ? text.extensionOnline : text.extensionOffline}</dd>
            </div>
            <div>
              <dt>{text.pairingToken}</dt>
              <dd className="token">{snapshot.token ? `${snapshot.token.slice(0, 8)}…${snapshot.token.slice(-6)}` : "—"}</dd>
            </div>
          </dl>
          <button
            type="button"
            className="btn"
            disabled={!snapshot.token}
            onClick={() => void window.bridge.copyToken().then((r) => report(r, text.copyTokenToast))}
          >
            {text.copyToken}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!snapshot.token}
            onClick={() => void window.bridge.startPairing().then((r) => report(r, text.startPairingToast))}
          >
            {text.startPairing}
          </button>
          <p className="hint">{text.pairingHint}</p>
        </section>

        <section className="card">
          <h2>{text.whitelistTitle}</h2>
          {snapshot.whitelist.length === 0 ? (
            <p className="empty">{text.whitelistEmpty}</p>
          ) : (
            <ul className="whitelist">
              {snapshot.whitelist.map((dir) => (
                <li key={dir}>
                  <span title={dir}>{dir}</span>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => void window.bridge.removeWhitelist(dir).then((r) => report(r, text.removeToast(dir)))}
                  >
                    {text.remove}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn primary" onClick={() => void handleAddDirectory()}>
            {text.addDirectory}
          </button>
        </section>
      </div>

      <section className="card">
        <h2>{text.startupTitle}</h2>
        <div className="setting-row">
          <div className="setting-text">
            <span className={`badge ${snapshot.autoLaunch ? "badge-on" : ""}`}>
              {snapshot.autoLaunch ? text.startupOn : text.startupOff}
            </span>
            <p className="hint">{text.startupHint}</p>
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() =>
              void window.bridge
                .setAutoLaunch(!snapshot.autoLaunch)
                .then((r) => report(r, snapshot.autoLaunch ? text.startupOff : text.startupOn))
            }
          >
            {snapshot.autoLaunch ? text.startupDisable : text.startupEnable}
          </button>
        </div>
      </section>

      <section className="card grow">
        <div className="tabs">
          <button type="button" className={tab === "steps" ? "tab active" : "tab"} onClick={() => setTab("steps")}>
            {text.timelineTab(snapshot.steps.length)}
          </button>
          <button type="button" className={tab === "audit" ? "tab active" : "tab"} onClick={() => setTab("audit")}>
            {text.auditTab(snapshot.audit.length)}
          </button>
          <button
            type="button"
            className="tab right"
            onClick={() => void window.bridge.refreshAudit().then((r) => report(r, text.refreshToast))}
          >
            {text.refresh}
          </button>
        </div>

        {tab === "steps" ? (
          snapshot.steps.length === 0 ? (
            <p className="empty">{text.stepsEmpty}</p>
          ) : (
            <ol className="timeline">
              {[...snapshot.steps].reverse().map((step) => (
                <li key={step.id}>
                  <span className="time">{formatTime(step.at, locale)}</span>
                  <span className={stepStatusClass(step.status)}>{stepStatusLabel(locale, step.status)}</span>
                  <span className="tool">{step.tool}</span>
                  {step.index !== undefined && step.total !== undefined ? (
                    <span className="index">
                      {step.index + 1}/{step.total}
                    </span>
                  ) : null}
                  {step.durationMs !== undefined ? <span className="duration">{step.durationMs}ms</span> : null}
                  <span className="summary">{step.error ? step.error.message : (step.summary ?? "")}</span>
                </li>
              ))}
            </ol>
          )
        ) : snapshot.audit.length === 0 ? (
          <p className="empty">{text.auditEmpty}</p>
        ) : (
          <ol className="timeline">
            {snapshot.audit.map((entry, index) => (
              <li key={`${entry.ts}-${index}`}>
                <span className="time">{formatTime(entry.ts, locale)}</span>
                <span className={`status ${entry.ok === false ? "status-failed" : "status-succeeded"}`}>
                  {entry.type}
                </span>
                <span className="tool">{entry.tool ?? entry.action ?? "—"}</span>
                {entry.riskLevel ? <span className={`risk-tag risk-${entry.riskLevel}`}>{riskLabel(locale, entry.riskLevel)}</span> : null}
                <span className="summary">{entry.error ? entry.error.message : (entry.summary ?? "")}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="card">
        <h2>{text.debugTitle}</h2>
        <p className="hint">{text.debugHint}</p>
        <button
          type="button"
          className="btn"
          onClick={() => void window.bridge.simulateApproval().then((r) => report(r, text.debugSimulateToast))}
        >
          {text.debugSimulate}
        </button>
      </section>
    </div>
  );
}
