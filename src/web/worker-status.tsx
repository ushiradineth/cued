/** @jsxImportSource hono/jsx */
import type { WorkerStatus } from "./system-model";

const workerLabels = {
  online: ["Worker online", "Receiving worker heartbeats"],
  stale: ["Worker stale", "Worker heartbeat is overdue"],
  unknown: ["Worker unknown", "No worker heartbeat received yet"],
  error: ["Render error", "The latest render outcome was a recent failure"],
  offline: ["Worker offline", "No worker heartbeat for at least 3 minutes"],
} satisfies Record<WorkerStatus["state"], [string, string]>;

export function WorkerIndicator({ status }: { status: WorkerStatus }) {
  const [label, title] = workerLabels[status.state];
  return (
    <span
      class="worker-indicator"
      data-worker-state={status.state}
      title={title}
    >
      <span class="worker-indicator-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
