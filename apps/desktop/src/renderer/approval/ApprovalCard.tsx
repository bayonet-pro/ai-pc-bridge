import { useEffect, useState } from "react";
import { remainingSeconds } from "../../shared/ipc";
import type { ApprovalView } from "../../shared/ipc";
import { ACTION_LABELS, RISK_LABELS, SCOPE_LABELS } from "../labels";

interface ApprovalCardProps {
  approval: ApprovalView;
  pendingCount: number;
  onDecision: (approvalId: string, decision: "approve_once" | "deny" | "takeover") => void;
}

export function ApprovalCard({ approval, pendingCount, onDecision }: ApprovalCardProps) {
  const [seconds, setSeconds] = useState(() => remainingSeconds(approval, Date.now()));
  const autoApprove = approval.autoApproveOnTimeout === true;

  useEffect(() => {
    setSeconds(remainingSeconds(approval, Date.now()));
    const timer = window.setInterval(() => {
      setSeconds(remainingSeconds(approval, Date.now()));
    }, 500);
    return () => window.clearInterval(timer);
  }, [approval]);

  return (
    <div className={`approval risk-${approval.riskLevel}${autoApprove ? " auto-exec" : ""}`}>
      <header className="approval-head">
        <span className={`risk-tag risk-${approval.riskLevel}`}>
          {RISK_LABELS[approval.riskLevel]}
        </span>
        <span className="approval-title">
          {ACTION_LABELS[approval.actionType] ?? approval.actionType}
        </span>
        <span
          className="countdown"
          title={autoApprove ? "倒计时结束将自动执行，点「现在不行」可立即取消" : "超时未响应将自动拒绝"}
        >
          {seconds}s
        </span>
      </header>

      <p className="approval-summary">{approval.summary}</p>
      {autoApprove ? (
        <p className="approval-auto">
          3 秒真鼠标保护：倒计时结束将自动执行；点「现在不行」立即取消，急停快捷键随时有效。
        </p>
      ) : null}

      <dl className="approval-meta">
        <div>
          <dt>工具</dt>
          <dd>{approval.tool}</dd>
        </div>
        <div>
          <dt>影响范围</dt>
          <dd>{SCOPE_LABELS[approval.impact.scope] ?? approval.impact.scope}</dd>
        </div>
      </dl>

      <ul className="targets">
        {approval.impact.targets.map((target) => (
          <li key={target} title={target}>
            {target}
          </li>
        ))}
      </ul>
      {approval.impact.detail ? <p className="approval-detail">{approval.impact.detail}</p> : null}

      <footer className="approval-actions">
        <button type="button" className="btn primary" onClick={() => onDecision(approval.id, "approve_once")}>
          允许一次
        </button>
        <button type="button" className="btn danger" onClick={() => onDecision(approval.id, "deny")}>
          {autoApprove ? "现在不行（拒绝）" : "拒绝"}
        </button>
        <button type="button" className="btn" onClick={() => onDecision(approval.id, "takeover")}>
          我来接管
        </button>
      </footer>
      {pendingCount > 1 ? <p className="approval-queue">另有 {pendingCount - 1} 个待审批操作</p> : null}
    </div>
  );
}
