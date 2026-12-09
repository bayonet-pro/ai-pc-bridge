import { useEffect, useState } from "react";
import { PERMISSION_MODE_LABELS } from "@ai-pc-bridge/shared";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import type { ActionResult, DesktopSnapshot } from "../../shared/ipc";
import {
  MODE_DESCRIPTIONS,
  RISK_LABELS,
  STATUS_LABELS,
  formatTime,
  stepStatusClass,
} from "../labels";

const MODES: readonly PermissionMode[] = ["readonly", "assist", "auto"];

const STATUS_TEXT: Record<DesktopSnapshot["status"], string> = {
  starting: "启动中",
  unconfigured: "未配置白名单",
  connecting: "连接中",
  connected: "网关已连接",
  disconnected: "网关未连接",
  stopped: "已停止",
};

interface PanelProps {
  snapshot: DesktopSnapshot;
}

export function Panel({ snapshot }: PanelProps) {
  const [message, setMessage] = useState<string>("");
  const [tab, setTab] = useState<"steps" | "audit">("steps");

  useEffect(() => {
    if (message === "") {
      return;
    }
    const timer = setTimeout(() => setMessage(""), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  const report = (result: ActionResult, fallback: string): void => {
    setMessage(result.ok ? (result.message ?? fallback) : `失败：${result.message ?? "未知错误"}`);
  };

  const handleAddDirectory = async (): Promise<void> => {
    const dir = await window.bridge.pickDirectory();
    if (!dir) {
      return;
    }
    report(await window.bridge.addWhitelist(dir), `已添加授权目录 ${dir}`);
  };

  return (
    <div className="panel">
      <header className="panel-head">
        <div>
          <h1>AI PC Bridge 控制面板</h1>
          <p className="sub">
            <span className={`dot dot-${snapshot.status}`} />
            {STATUS_TEXT[snapshot.status]}
            {snapshot.statusMessage ? ` · ${snapshot.statusMessage}` : ""}
          </p>
        </div>
        <div className="head-actions">
          {snapshot.emergency.triggered ? (
            <button
              type="button"
              className="btn"
              onClick={() => void window.bridge.emergencyReset().then((r) => report(r, "急停已解除"))}
            >
              解除急停
            </button>
          ) : (
            <button
              type="button"
              className="btn danger"
              onClick={() => void window.bridge.emergencyStop().then((r) => report(r, "已触发全局急停"))}
            >
              紧急停止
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
        <h2>权限档位</h2>
        <div className="mode-row">
          {MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className={`mode ${snapshot.mode === mode ? "active" : ""}`}
              onClick={() => void window.bridge.setMode(mode).then((r) => report(r, `已切换到「${PERMISSION_MODE_LABELS[mode]}」`))}
            >
              <strong>{PERMISSION_MODE_LABELS[mode]}</strong>
              <span>{MODE_DESCRIPTIONS[mode]}</span>
            </button>
          ))}
        </div>
        <p className="hint">
          全局急停快捷键：<code>{snapshot.hotkey.accelerator}</code>
          {snapshot.hotkey.registered ? "" : `（未注册成功：${snapshot.hotkey.message ?? "未知原因"}）`}
        </p>
      </section>

      <div className="grid">
        <section className="card">
          <h2>浏览器扩展配对</h2>
          <dl className="kv">
            <div>
              <dt>网关端口</dt>
              <dd>{snapshot.runtime ? snapshot.runtime.port : "—"}</dd>
            </div>
            <div>
              <dt>扩展状态</dt>
              <dd>{snapshot.extensionOnline ? "在线" : "未连接"}</dd>
            </div>
            <div>
              <dt>配对 Token</dt>
              <dd className="token">{snapshot.token ? `${snapshot.token.slice(0, 8)}…${snapshot.token.slice(-6)}` : "—"}</dd>
            </div>
          </dl>
          <button
            type="button"
            className="btn"
            disabled={!snapshot.token}
            onClick={() => void window.bridge.copyToken().then((r) => report(r, "配对 Token 已复制"))}
          >
            一键复制配对 Token
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!snapshot.token}
            onClick={() => void window.bridge.startPairing().then((r) => report(r, "自动配对窗口已开启"))}
          >
            开启一键自动配对（60 秒）
          </button>
          <p className="hint">
            点击后 60 秒内，在扩展弹窗点「自动配对」，端口与 Token 会自动填入，无需手动复制粘贴。
          </p>
        </section>

        <section className="card">
          <h2>目录白名单</h2>
          {snapshot.whitelist.length === 0 ? (
            <p className="empty">尚未授权任何目录，AI 无法访问本机文件。</p>
          ) : (
            <ul className="whitelist">
              {snapshot.whitelist.map((dir) => (
                <li key={dir}>
                  <span title={dir}>{dir}</span>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => void window.bridge.removeWhitelist(dir).then((r) => report(r, `已移除 ${dir}`))}
                  >
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn primary" onClick={() => void handleAddDirectory()}>
            添加授权目录…
          </button>
        </section>
      </div>

      <section className="card grow">
        <div className="tabs">
          <button type="button" className={tab === "steps" ? "tab active" : "tab"} onClick={() => setTab("steps")}>
            任务时间轴（{snapshot.steps.length}）
          </button>
          <button type="button" className={tab === "audit" ? "tab active" : "tab"} onClick={() => setTab("audit")}>
            审计记录（{snapshot.audit.length}）
          </button>
          <button
            type="button"
            className="tab right"
            onClick={() => void window.bridge.refreshAudit().then((r) => report(r, "审计记录已刷新"))}
          >
            刷新
          </button>
        </div>

        {tab === "steps" ? (
          snapshot.steps.length === 0 ? (
            <p className="empty">暂无任务步骤。AI 发起工具调用后会在此实时显示。</p>
          ) : (
            <ol className="timeline">
              {[...snapshot.steps].reverse().map((step) => (
                <li key={step.id}>
                  <span className="time">{formatTime(step.at)}</span>
                  <span className={stepStatusClass(step.status)}>{STATUS_LABELS[step.status]}</span>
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
          <p className="empty">暂无审计记录。</p>
        ) : (
          <ol className="timeline">
            {snapshot.audit.map((entry, index) => (
              <li key={`${entry.ts}-${index}`}>
                <span className="time">{formatTime(entry.ts)}</span>
                <span className={`status ${entry.ok === false ? "status-failed" : "status-succeeded"}`}>
                  {entry.type}
                </span>
                <span className="tool">{entry.tool ?? entry.action ?? "—"}</span>
                {entry.riskLevel ? <span className={`risk-tag risk-${entry.riskLevel}`}>{RISK_LABELS[entry.riskLevel]}</span> : null}
                <span className="summary">{entry.error ? entry.error.message : (entry.summary ?? "")}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="card">
        <h2>验收调试</h2>
        <p className="hint">
          发起一条会被风险规则命中的模拟命令（<code>echo Remove-Item -Recurse</code>），用于肉眼验收右下角置顶审批弹窗。
        </p>
        <button
          type="button"
          className="btn"
          onClick={() => void window.bridge.simulateApproval().then((r) => report(r, "已发起模拟高危命令"))}
        >
          模拟高危审批
        </button>
      </section>
    </div>
  );
}
