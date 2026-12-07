import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import "../shared/theme.css";

interface TaskResultData {
  taskId?: string;
  run_id?: string;
  year?: number;
  months?: number;
  status?: string;
  current_step?: string;
  progress_percent?: number;
  statusMessage?: string;
  summary?: {
    year: number;
    total_orders: number;
    total_revenue: string;
    by_month?: Array<{ month: string; revenue: string; orders: number }>;
  } | null;
}

function TaskStatusApp() {
  const { app } = useApp({
    appInfo: { name: "stockroom-task-status", version: "1.0.0" },
  });
  const [data, setData] = useState<TaskResultData | null>(null);

  useEffect(() => {
    if (!app) return;
    app.ontoolresult = (params) => {
      const sc = params.structuredContent as TaskResultData | undefined;
      if (sc) setData(sc);
    };
  }, [app]);

  const status = data?.status ?? "working";
  const percent = data?.progress_percent ?? (status === "completed" || status === "published" ? 100 : 15);
  const id = data?.taskId ?? data?.run_id ?? "—";

  return (
    <div style={{ padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <strong>Sales Report Task</strong>
        <span
          style={{
            padding: "2px 8px",
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 600,
            background: status === "completed" || status === "published" ? "#16a34a22" : status === "failed" || status === "cancelled" ? "#dc262622" : "#2563eb22",
            color: status === "completed" || status === "published" ? "#16a34a" : status === "failed" || status === "cancelled" ? "#dc2626" : "#2563eb",
          }}
        >
          {status}
        </span>
      </div>
      <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 8 }}>ID: {id} · Step: {data?.current_step ?? "queued"}</div>
      <div style={{ width: "100%", height: 8, background: "#e5e7eb", borderRadius: 4, overflow: "hidden", marginBottom: 12 }}>
        <div style={{ width: `${Math.min(100, Math.max(0, percent))}%`, height: "100%", background: "#2563eb", transition: "width 0.3s ease" }} />
      </div>
      {data?.statusMessage && <p style={{ fontSize: 13, margin: "0 0 12px" }}>{data.statusMessage}</p>}
      {data?.summary && (
        <div style={{ borderTop: "1px solid #e5e7eb", paddingTop: 12, fontSize: 13 }}>
          <div><strong>Year:</strong> {data.summary.year}</div>
          <div><strong>Total Orders:</strong> {data.summary.total_orders}</div>
          <div><strong>Total Revenue:</strong> ${data.summary.total_revenue}</div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatusApp />);
