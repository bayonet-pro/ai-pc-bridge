import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApprovalCard } from "./approval/ApprovalCard";
import { Panel } from "./panel/Panel";
import { useSnapshot } from "./useSnapshot";
import "./styles.css";

const view = new URLSearchParams(window.location.search).get("view") ?? "panel";

function App() {
  const snapshot = useSnapshot();

  if (!snapshot) {
    return <div className="loading">正在连接本地网关…</div>;
  }

  if (view === "approval") {
    const approval = snapshot.pendingApprovals[0];
    if (!approval) {
      return <div className="loading">没有待审批的操作</div>;
    }
    return (
      <ApprovalCard
        approval={approval}
        pendingCount={snapshot.pendingApprovals.length}
        onDecision={(approvalId, decision) => {
          void window.bridge.resolveApproval(approvalId, decision);
        }}
      />
    );
  }

  return <Panel snapshot={snapshot} />;
}

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
