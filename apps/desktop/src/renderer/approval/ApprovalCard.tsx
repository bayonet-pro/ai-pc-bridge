import { useEffect, useState } from "react";
import { remainingSeconds } from "../../shared/ipc";
import type { ApprovalView } from "../../shared/ipc";
import type { Locale } from "../../shared/locale";
import { actionLabel, riskLabel, scopeLabel, uiText } from "../labels";

interface ApprovalCardProps {
  approval: ApprovalView;
  pendingCount: number;
  locale?: Locale;
  onDecision: (approvalId: string, decision: "approve_once" | "deny" | "takeover") => void;
}

export function ApprovalCard({ approval, pendingCount, locale = "zh", onDecision }: ApprovalCardProps) {
  const [seconds, setSeconds] = useState(() => remainingSeconds(approval, Date.now()));
  const autoApprove = approval.autoApproveOnTimeout === true;
  const text = uiText(locale);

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
        <span className={`risk-tag risk-${approval.riskLevel}`}>{riskLabel(locale, approval.riskLevel)}</span>
        <span className="approval-title">{actionLabel(locale, approval.actionType)}</span>
        <span className="countdown" title={autoApprove ? text.countdownAutoTitle : text.countdownDenyTitle}>
          {seconds}s
        </span>
      </header>

      <p className="approval-summary">{approval.summary}</p>
      {autoApprove ? <p className="approval-auto">{text.autoNote}</p> : null}

      <dl className="approval-meta">
        <div>
          <dt>{text.toolLabel}</dt>
          <dd>{approval.tool}</dd>
        </div>
        <div>
          <dt>{text.scopeLabel}</dt>
          <dd>{scopeLabel(locale, approval.impact.scope)}</dd>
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
          {text.approveOnce}
        </button>
        <button type="button" className="btn danger" onClick={() => onDecision(approval.id, "deny")}>
          {autoApprove ? text.denyNow : text.deny}
        </button>
        <button type="button" className="btn" onClick={() => onDecision(approval.id, "takeover")}>
          {text.takeover}
        </button>
      </footer>
      {pendingCount > 1 ? <p className="approval-queue">{text.queueMore(pendingCount - 1)}</p> : null}
    </div>
  );
}
