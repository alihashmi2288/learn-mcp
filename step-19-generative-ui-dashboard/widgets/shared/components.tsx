import React from "react";

export function parseToolPayload<T>(result: {
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}): T | null {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as T;
  }
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export interface WidgetShellProps {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
}

export function WidgetShell({ title, subtitle, actions, error, children }: WidgetShellProps) {
  return (
    <div className="card">
      <div className="header">
        <div>
          <h2 className="title">{title}</h2>
          {subtitle && <div className="subtitle">{subtitle}</div>}
        </div>
        {actions && (
          <div className="row-actions" style={{ marginTop: 0 }}>
            {actions}
          </div>
        )}
      </div>
      {error && <ErrorBanner message={error} />}
      {children}
    </div>
  );
}

export interface KpiCardProps {
  label: string;
  value: string | number;
  delta?: string;
  tone?: "neutral" | "positive" | "warning";
}

export function KpiCard({ label, value, delta, tone = "neutral" }: KpiCardProps) {
  const toneClass = tone === "neutral" ? "" : tone;
  return (
    <div className="kpi-card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {delta && <div className={`kpi-delta ${toneClass}`}>{delta}</div>}
    </div>
  );
}

export function KpiGrid({ children }: { children: React.ReactNode }) {
  return <div className="kpi-grid">{children}</div>;
}

export function StatusBadge({
  status,
  tone,
}: {
  status: string;
  tone?: "success" | "warning" | "danger" | "info";
}) {
  const resolved =
    tone ??
    (status === "completed" || status === "published" || status === "delivered" || status === "confirmed"
      ? "success"
      : status === "failed" || status === "cancelled"
        ? "danger"
        : status === "input_required" || status === "pending"
          ? "warning"
          : "info");
  const cls = resolved === "success" ? "badge" : `badge ${resolved}`;
  return <span className={cls}>{status}</span>;
}

export function ProgressBar({
  percent,
  label,
}: {
  percent: number;
  label?: string;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <div className="bar-row">
      {label && (
        <div className="bar-meta">
          <span>{label}</span>
          <span>{clamped}%</span>
        </div>
      )}
      <div className="bar-track" role="progressbar" aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100}>
        <div className="bar-fill" style={{ width: `${clamped}%` }} />
      </div>
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return <div className="error">{message}</div>;
}

export function EmptyState({ message }: { message: string }) {
  return <div className="empty-state">{message}</div>;
}
