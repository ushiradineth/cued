/** @jsxImportSource hono/jsx */
import type { Child } from "hono/jsx";
import type { Config } from "../config";
import { localDateTime } from "../domain/time";
import type { purge } from "../jobs/purge";
import { LINK_TTL_SECONDS } from "../media/links";
import type { Platform } from "../platforms/types";
import { autofillTime } from "./calendar-model";
import type { queueCounts, systemJobs } from "./system-model";
import {
  Action,
  Layout,
  Notice,
  OperatorStatus,
  clipPath,
  gib,
  platformNames,
  workerAge,
} from "./views";

type Account = {
  platform: Platform;
  configured: boolean;
  connected: boolean;
  expired: boolean;
  name?: string | undefined;
  scopes?: string[] | undefined;
  expiresAt?: number | null | undefined;
  today: number;
};

type SystemProps = ReturnType<typeof systemJobs> &
  Pick<
    Config,
    "timeZone" | "dailyCap" | "originalDays" | "exportDays" | "publicOrigin"
  > & {
    accounts: Account[];
    worker: { name: string; seenAt: number } | null;
    totals: ReturnType<typeof queueCounts>;
    free: number;
    total: number;
    paused: boolean;
    publicLinks: boolean;
    message?: string | undefined;
    cleanup?: ReturnType<typeof purge> | undefined;
  };

function SystemSection({
  name,
  id,
  children,
}: {
  name: string;
  id: string;
  children: Child;
}) {
  return (
    <section id={id} class="system-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{name}</h2>
      {children}
    </section>
  );
}

function Table({
  label,
  columns,
  children,
}: {
  label: string;
  columns: string[];
  children: Child;
}) {
  return (
    <div
      class="system-table-wrap"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table class="system-table queue-mono" aria-label={label}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function LocalTime({ at, timeZone }: { at: number; timeZone: string }) {
  return (
    <time datetime={new Date(at).toISOString()} title={timeZone}>
      {localDateTime(at, timeZone).replace("T", " ")}
    </time>
  );
}

function Accounts({
  accounts,
  timeZone,
  dailyCap,
}: Pick<SystemProps, "accounts" | "timeZone" | "dailyCap">) {
  return (
    <SystemSection name="Accounts" id="accounts">
      <Table
        label="Platform accounts"
        columns={[
          "Platform",
          "Account",
          "Status",
          "Scopes",
          "Access expiry",
          "Posts today",
          "Action",
        ]}
      >
        {accounts.map((account) => {
          const scopes = account.scopes?.join(", ");
          const status = account.expired
            ? "Expired"
            : account.connected
              ? "connected"
              : account.configured
                ? "not connected"
                : "not configured";
          return (
            <tr key={account.platform}>
              <th scope="row">{platformNames[account.platform]}</th>
              <td>{account.name || "—"}</td>
              <td>{status}</td>
              <td>
                <span class="scope-list" title={scopes}>
                  {scopes || "—"}
                </span>
              </td>
              <td>
                {account.expiresAt != null ? (
                  <LocalTime at={account.expiresAt} timeZone={timeZone} />
                ) : account.expiresAt === null ? (
                  "Not reported"
                ) : (
                  "—"
                )}
              </td>
              <td title="ShuClips daily scheduling cap, not provider API quota">
                {account.today} / {dailyCap}
              </td>
              <td>
                {account.configured ? (
                  <form
                    method="post"
                    action={`/oauth/${account.platform}/start`}
                  >
                    <button
                      class="system-text-action"
                      aria-label={`${account.connected || account.expired ? "Reconnect" : "Connect"} ${platformNames[account.platform]}`}
                    >
                      {account.connected || account.expired
                        ? "Reconnect"
                        : "Connect"}
                    </button>
                  </form>
                ) : account.platform === "instagram" ? (
                  <span title="Add Meta app credentials and a Unified Login configuration ID">
                    Needs Meta setup
                  </span>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          );
        })}
      </Table>
      {accounts.some(
        (account) => account.platform === "tiktok" && account.connected,
      ) && (
        <p class="system-warn">
          TikTok sign-in does not confirm Direct Post approval.
        </p>
      )}
    </SystemSection>
  );
}

function Cleanup({ cleanup }: { cleanup?: SystemProps["cleanup"] }) {
  const hasFiles = !!(cleanup?.originals.length || cleanup?.exports.length);
  return (
    <>
      <form action="/ui/system#storage" method="post" class="storage-actions">
        <Action value="purge_preview">Run purge (dry run)</Action>
        {cleanup?.dryRun && hasFiles && (
          <button
            type="submit"
            name="action"
            value="purge"
            data-confirm-purge=""
          >
            Purge eligible files
          </button>
        )}
      </form>
      {cleanup && (
        <p class="queue-mono" role="status">
          {cleanup.dryRun ? "Dry run" : "Deleted"} · {cleanup.originals.length}{" "}
          originals · {cleanup.exports.length} exports
          {cleanup.dryRun ? " · no files deleted" : ""}
        </p>
      )}
    </>
  );
}

export function SystemPage({
  accounts,
  worker,
  completed,
  active,
  totals,
  jobs,
  paused,
  free,
  total,
  publicLinks,
  publicOrigin,
  timeZone,
  dailyCap,
  originalDays,
  exportDays,
  message,
  cleanup,
}: SystemProps) {
  const age = worker ? workerAge(worker) : 0;
  const used = Math.max(0, total - free);
  return (
    <Layout
      page="System"
      status={
        <OperatorStatus
          worker={worker}
          free={free}
          rendering={totals.render.active}
          publishing={totals.publish.active}
        />
      }
    >
      <h1 class="sr-only">System</h1>
      <div class="system-settings">
        <Notice message={message} />
        <Accounts accounts={accounts} timeZone={timeZone} dailyCap={dailyCap} />
        <SystemSection name="Worker" id="worker">
          <div class="system-worker queue-mono">
            <p>{worker?.name ?? "No worker heartbeat"}</p>
            <p>
              {worker && (
                <span title={localDateTime(worker.seenAt, timeZone)}>
                  {age < 3 ? "online" : "offline"} · {age}m ago
                </span>
              )}
            </p>
            <p>{active.find((render) => render.encoder)?.encoder ?? "—"}</p>
            <p>{completed} completed today</p>
          </div>
          {active.map(({ clipId, encoder, since }) => (
            <div class="system-worker queue-mono" key={clipId}>
              <a href={clipPath(clipId)} title={clipId}>
                {clipId.slice(0, 8)}
              </a>
              <p>rendering</p>
              <p>
                <LocalTime at={since} timeZone={timeZone} />
              </p>
              <p>{encoder ?? "—"}</p>
            </div>
          ))}
          {!!active.length && (
            <progress
              class="system-render-progress"
              aria-label="Rendering; percent not reported"
            />
          )}
        </SystemSection>
        <SystemSection name="Queue" id="queue">
          <Table
            label="Queue counts"
            columns={["Type", "Queued", "Running", "Failed"]}
          >
            {(["render", "publish"] as const).map((kind) => (
              <tr key={kind}>
                <th scope="row">{kind}</th>
                <td>{totals[kind].queued}</td>
                <td>{totals[kind].active}</td>
                <td>{totals[kind].failed}</td>
              </tr>
            ))}
          </Table>
          <Table
            label="Upcoming publishing jobs"
            columns={["Job", "Clip", "State", "Not before"]}
          >
            {jobs.length ? (
              jobs.map((job) => (
                <tr key={job.id}>
                  <th scope="row" title={job.id}>
                    {job.id.slice(0, 8)}
                  </th>
                  <td>
                    <a href={clipPath(job.clipId)} title={job.clipId}>
                      {job.clipId.slice(0, 8)}
                    </a>
                  </td>
                  <td>{job.state}</td>
                  <td>
                    <LocalTime at={job.notBefore} timeZone={timeZone} />
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colspan={4} class="muted">
                  No publishing jobs.
                </td>
              </tr>
            )}
          </Table>
          <form
            method="post"
            action="/ui/system"
            class="toolbar system-publish"
          >
            <span>Publishing {paused ? "paused" : "running"}</span>
            <Action value={paused ? "resume" : "pause"}>
              {paused ? "Resume" : "Pause"}
            </Action>
          </form>
        </SystemSection>
        <SystemSection name="Storage" id="storage">
          <p class="queue-mono">
            {gib(free)} GiB free / {gib(total)} GiB
          </p>
          <meter
            class="system-storage-meter"
            min={0}
            max={total || 1}
            value={used}
            aria-label="Disk in use"
          />
          <dl class="system-fields">
            <div>
              <dt>Delete originals after all platforms done</dt>
              <dd>{originalDays} days</dd>
            </div>
            <div>
              <dt>Keep exports</dt>
              <dd>{exportDays} days</dd>
            </div>
          </dl>
          <Cleanup cleanup={cleanup} />
        </SystemSection>
        <SystemSection name="Public media links" id="media-links">
          <p class="queue-mono">
            {publicLinks
              ? "enabled"
              : publicOrigin
                ? "disabled"
                : "not configured"}
            {publicOrigin &&
              ` · ${new URL(publicOrigin).hostname} · lifetime ${LINK_TTL_SECONDS / 3600}h`}
          </p>
          <form action="/ui/system" method="post">
            <Action
              value={publicLinks ? "links_off" : "links_on"}
              disabled={!publicOrigin}
            >
              {publicLinks ? "Disable links" : "Enable links"}
            </Action>
          </form>
          <p class="muted">
            {publicOrigin
              ? "Signed export requests are not recorded here."
              : "A separate HTTPS origin is required for Instagram and TikTok to fetch exports."}
          </p>
        </SystemSection>
        <SystemSection name="Defaults" id="defaults">
          <dl class="system-fields system-defaults">
            <div>
              <dt>Timezone</dt>
              <dd>{timeZone}</dd>
            </div>
            <div>
              <dt>Auto-fill cadence</dt>
              <dd>Every day at {autofillTime}</dd>
            </div>
            <div>
              <dt>Daily cap per platform</dt>
              <dd>{dailyCap} posts</dd>
            </div>
          </dl>
        </SystemSection>
        <SystemSection name="CLI token" id="cli-token">
          <p class="queue-mono">Managed on the server</p>
          <p class="muted">
            The dashboard does not display or rotate the CLI token.
          </p>
        </SystemSection>
      </div>
    </Layout>
  );
}
