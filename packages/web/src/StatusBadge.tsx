import type { Status } from "./connection";

export function StatusBadge({ status }: { status: Status }) {
  if (status === "open") return null;
  const label = { connecting: "Connecting...", reconnecting: "Reconnecting...", replaced: "Open in another tab" }[status];
  return <span className="status-badge">{label}</span>;
}
