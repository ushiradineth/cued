/** @jsxImportSource hono/jsx */
import type { Child } from "hono/jsx";
import type { Config } from "../config";
import { localDateTime } from "../domain/time";
import type { purge } from "../jobs/purge";
import type { Platform } from "../platforms/types";
import { PageHeading } from "./shell";
import type { WorkerStatus, queueCounts, systemJobs } from "./system-model";
import {
  Action,
  Layout,
  Notice,
  OperatorStatus,
  clipPath,
  gib,
  platformNames,
} from "./views";
import { WorkerIndicator } from "./worker-status";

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
  Pick<Config, "timeZone" | "dailyCap" | "originalDays" | "exportDays"> & {
    accounts: Account[];
    worker: { name: string; seenAt: number } | null;
    workerStatus: WorkerStatus;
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
  publicLinks,
}: Pick<SystemProps, "accounts" | "timeZone" | "dailyCap" | "publicLinks">) {
  return (
    <SystemSection name="Accounts" id="accounts">
      <div class="system-accounts">
        {accounts.map((account) => {
          const platform = platformNames[account.platform];
          const action =
            account.connected || account.expired ? "Reconnect" : "Connect";
          const status = account.expired
            ? "Expired"
            : account.connected
              ? account.name || "Connected"
              : account.configured
                ? "Not connected"
                : "Not configured";
          return (
            <section
              key={account.platform}
              class="system-account"
              aria-labelledby={`account-${account.platform}`}
            >
              <div class="system-account-heading">
                <h3 id={`account-${account.platform}`}>{platform}</h3>
                {account.configured && (
                  <form
                    method="post"
                    action={`/oauth/${account.platform}/start`}
                  >
                    <button aria-label={`${action} ${platform}`}>
                      {action}
                    </button>
                  </form>
                )}
              </div>
              <p class={account.expired ? "system-warn" : "muted"}>{status}</p>
              {!account.configured && account.platform === "instagram" && (
                <p class="muted">
                  Needs Meta app credentials and a Unified Login configuration
                  ID.
                </p>
              )}
              {account.connected && (
                <>
                  {!publicLinks && account.platform !== "youtube" && (
                    <p class="system-warn">
                      Publishing unavailable: media links disabled.
                    </p>
                  )}
                  <p>
                    <span class="queue-mono">
                      {account.today} / {dailyCap}
                    </span>{" "}
                    posts today
                  </p>
                  {(account.scopes?.length ||
                    account.expiresAt !== undefined) && (
                    <details class="system-account-details">
                      <summary>Connection details</summary>
                      {!!account.scopes?.length && (
                        <p>Scopes: {account.scopes.join(", ")}</p>
                      )}
                      {account.expiresAt !== undefined && (
                        <p>
                          Access expiry:{" "}
                          {account.expiresAt === null ? (
                            "Not reported"
                          ) : (
                            <LocalTime
                              at={account.expiresAt}
                              timeZone={timeZone}
                            />
                          )}
                        </p>
                      )}
                    </details>
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>
    </SystemSection>
  );
}

function Cleanup({ cleanup }: { cleanup?: SystemProps["cleanup"] }) {
  const hasFiles = !!(cleanup?.originals.length || cleanup?.exports.length);
  return (
    <>
      <form
        action="/ui/system#storage"
        method="post"
        class="toolbar storage-actions"
      >
        <Action value="purge_preview">Preview cleanup</Action>
        {cleanup?.dryRun && hasFiles && (
          <button
            class="danger-action"
            type="submit"
            name="action"
            value="purge"
            data-confirm-purge=""
          >
            Delete eligible files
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
  workerStatus,
  completed,
  active,
  totals,
  jobs,
  paused,
  free,
  total,
  publicLinks,
  timeZone,
  dailyCap,
  originalDays,
  exportDays,
  message,
  cleanup,
}: SystemProps) {
  const used = Math.max(0, total - free);
  return (
    <Layout
      page="System"
      status={
        <OperatorStatus
          workerStatus={workerStatus}
          rendering={totals.render.active}
          publishing={totals.publish.active}
        />
      }
    >
      <PageHeading title="System" meta={timeZone}>
        <form method="post" action="/logout">
          <button type="submit">Sign out</button>
        </form>
      </PageHeading>
      <Notice message={message} />
      <Accounts
        accounts={accounts}
        timeZone={timeZone}
        dailyCap={dailyCap}
        publicLinks={publicLinks}
      />
      <div class="system-tools">
        <SystemSection name="Worker" id="worker">
          <div class="system-worker-summary">
            <WorkerIndicator status={workerStatus} />
            <span>
              {completed} {completed === 1 ? "render" : "renders"} completed
              today
            </span>
          </div>
          <p class="muted">
            {worker ? (
              <>
                {worker.name} · Last heartbeat{" "}
                <LocalTime at={worker.seenAt} timeZone={timeZone} />
              </>
            ) : (
              "No heartbeat received yet."
            )}
          </p>
          {workerStatus.state === "error" && (
            <p>
              Failed render:{" "}
              <a href={clipPath(workerStatus.failure.clipId)}>
                clip {workerStatus.failure.clipId.slice(0, 8)}
              </a>{" "}
              · <LocalTime at={workerStatus.failure.at} timeZone={timeZone} />
            </p>
          )}
          {active.map(({ clipId, encoder, since }) => (
            <div class="system-worker queue-mono" key={clipId}>
              <a href={clipPath(clipId)} title={clipId}>
                {clipId.slice(0, 8)}
              </a>
              <p>Rendering</p>
              <p>
                <LocalTime at={since} timeZone={timeZone} />
              </p>
              {encoder && <p>{encoder}</p>}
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
          {paused && <p class="system-warn">Publishing paused</p>}
          <Table
            label="Queue counts"
            columns={["Type", "Queued", "Running", "Failed"]}
          >
            {(["render", "publish"] as const).map((kind) => (
              <tr key={kind}>
                <th scope="row">{kind === "render" ? "Render" : "Publish"}</th>
                <td>{totals[kind].queued}</td>
                <td>{totals[kind].active}</td>
                <td>{totals[kind].failed}</td>
              </tr>
            ))}
          </Table>
          {!!jobs.length && (
            <Table
              label="Publishing jobs"
              columns={["Clip", "Status", "Not before"]}
            >
              {jobs.map((job) => (
                <tr key={job.id}>
                  <th scope="row">
                    <a href={clipPath(job.clipId)} title={job.clipId}>
                      {job.clipId.slice(0, 8)}
                    </a>
                  </th>
                  <td>{job.state}</td>
                  <td>
                    <LocalTime at={job.notBefore} timeZone={timeZone} />
                  </td>
                </tr>
              ))}
            </Table>
          )}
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
              <dt>Originals after all platforms finish</dt>
              <dd>{originalDays} days</dd>
            </div>
            <div>
              <dt>Exports</dt>
              <dd>{exportDays} days</dd>
            </div>
          </dl>
          <Cleanup cleanup={cleanup} />
        </SystemSection>
      </div>
    </Layout>
  );
}
