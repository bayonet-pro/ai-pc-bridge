import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApprovalCard } from "./approval/ApprovalCard";
import { uiText } from "./labels";
import { Panel } from "./panel/Panel";
import { resolveLocale } from "../shared/locale";
import { useSnapshot } from "./useSnapshot";
import "./styles.css";

const params = new URLSearchParams(window.location.search);
const view = params.get("view") ?? "panel";
const locale = resolveLocale(params.get("locale"));
const text = uiText(locale);

function App() {
  const snapshot = useSnapshot();

  if (!snapshot) {
    return <div className="loading">{text.loading}</div>;
  }

  if (view === "approval") {
    const approval = snapshot.pendingApprovals[0];
    if (!approval) {
      return <div className="loading">{text.noApprovals}</div>;
    }
    return (
      <ApprovalCard
        approval={approval}
        pendingCount={snapshot.pendingApprovals.length}
        locale={snapshot.locale ?? locale}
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
