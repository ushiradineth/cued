/** @jsxImportSource hono/jsx */
import { localDateTime, plusDays } from "../domain/time";
import type { Posts } from "../domain/posts";
import type { Platform } from "../platforms/types";
import {
  autofillTime,
  type CalendarDay,
  type CalendarPeriod,
} from "./calendar-model";
import { Icon, PageHeading } from "./shell";
import {
  Action,
  Layout,
  OperatorStatus,
  ShortcutFooter,
  clipPath,
  platformNames,
  platforms,
} from "./views";

type Entry = CalendarDay["items"][number];
const initials = {
  youtube: "YT",
  tiktok: "TT",
  instagram: "IG",
} satisfies Record<Platform, string>;
const dateFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const dayNumber = dateFormat({ day: "2-digit", month: "short" });
const fullDay = dateFormat({ dateStyle: "long" });
const monthName = dateFormat({ month: "long", year: "numeric" });
const weekday = dateFormat({ weekday: "short" });
const dateAt = (date: string) => new Date(`${date}T12:00:00Z`);

export type AutoFill = {
  date: string;
  time: string;
  every: string;
  stagger: string;
  platforms: string[];
  error?: string;
  result?: ReturnType<Posts["auto"]>;
};

function CalendarReturn({ period }: { period: CalendarPeriod }) {
  return period.mode === "month" ? (
    <input type="hidden" name="month" value={period.month} />
  ) : (
    <input type="hidden" name="week" value={period.start} />
  );
}

function AutofillPanel({
  period,
  timeZone,
  values,
}: {
  period: Extract<CalendarPeriod, { mode: "week" }>;
  timeZone: string;
  values?: AutoFill | undefined;
}) {
  const now = localDateTime(Date.now(), timeZone);
  const firstSlot =
    now.slice(11) >= autofillTime ? plusDays(period.today, 1) : period.today;
  const date = period.start > firstSlot ? period.start : firstSlot;
  const result = values?.result;
  return (
    <aside class="calendar-autofill" aria-label="Auto-fill">
      <details open>
        <summary>Auto-fill</summary>
        <form method="post" action="/ui/calendar" class="calendar-fill-form">
          <CalendarReturn period={period} />
          <label class="field">
            Every{" "}
            <select name="every">
              <option value="day" selected={values?.every !== "week"}>
                day
              </option>
              <option value="week" selected={values?.every === "week"}>
                week
              </option>
            </select>
          </label>
          <label class="field" title={timeZone}>
            At{" "}
            <input
              type="time"
              name="time"
              value={values?.time ?? autofillTime}
              required
            />
          </label>
          <label class="field">
            Start{" "}
            <input
              type="date"
              name="date"
              min={period.today}
              value={values?.date ?? date}
              required
            />
          </label>
          <label class="field">
            Platform stagger
            <span class="calendar-stagger">
              <input
                name="stagger"
                type="number"
                min={0}
                max={180}
                value={values?.stagger ?? "30"}
                required
              />{" "}
              <span>min</span>
            </span>
          </label>
          <fieldset class="calendar-platforms" aria-label="Platforms">
            <legend>Platforms</legend>
            {platforms.map((platform) => (
              <label
                class="check"
                key={platform}
                title={platformNames[platform]}
              >
                <input
                  type="checkbox"
                  name="platform"
                  value={platform}
                  aria-label={platformNames[platform]}
                  checked={values ? values.platforms.includes(platform) : true}
                />{" "}
                {initials[platform]}
              </label>
            ))}
          </fieldset>
          {values?.error && (
            <p class="form-error" role="alert">
              {values.error}
            </p>
          )}
          {result ? (
            <p role="status">
              {result.through
                ? `${result.clips} clips · ${result.count} posts through ${dayNumber.format(dateAt(result.through))}`
                : "No approved drafts for the selected platforms."}
            </p>
          ) : (
            <p class="muted">
              Preview the dates before adding posts to the queue.
            </p>
          )}
          <div class="toolbar">
            <Action value="auto_preview">Preview</Action>
            <Action value="auto" variant="primary">
              Apply
            </Action>
          </div>
        </form>
      </details>
    </aside>
  );
}

function Unscheduled({ clips }: { clips: ReturnType<Posts["unscheduled"]> }) {
  return (
    <aside
      class="calendar-unscheduled"
      aria-labelledby="unscheduled-heading"
      tabIndex={0}
    >
      <h2 id="unscheduled-heading">
        Unscheduled <span class="queue-mono muted">{clips.length}</span>
      </h2>
      {clips.length ? (
        <ul>
          {clips.map(({ id, name, platforms }) => (
            <li key={id}>
              <a
                href={clipPath(id)}
                draggable="true"
                data-calendar-id={id}
                data-calendar-name={name}
                data-calendar-platforms={platforms.join(" ")}
              >
                <span class="calendar-clip-name" title={name}>
                  {name}
                </span>
                <span class="queue-mono muted">
                  {platforms.map((platform) => initials[platform]).join(" · ")}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p class="muted">No approved drafts.</p>
      )}
    </aside>
  );
}

function CalendarEntry({
  item,
  view,
}: {
  item: Entry;
  view: "week" | "hour-group" | "month";
}) {
  const label = `${item.name} · ${platformNames[item.platform]} · ${item.localTime} · ${item.status.replaceAll("_", " ")}`;
  return (
    <a
      class={view === "week" ? "week-entry" : "calendar-platform-entry"}
      data-state={item.status}
      href={`${clipPath(item.clipId)}#${item.platform}`}
      title={label}
      aria-label={label}
      draggable={item.movable ? "true" : "false"}
      data-calendar-id={item.movable ? item.id : undefined}
      data-calendar-name={item.name}
      data-calendar-when={`${item.date}T${item.localTime}`}
    >
      {view === "week" && <span class="calendar-clip-name">{item.name}</span>}
      <span class="calendar-entry-meta">
        {view === "month"
          ? `${item.localTime} ${initials[item.platform]}`
          : `${initials[item.platform]}${item.localTime.endsWith(":00") ? "" : ` ${item.localTime}`}`}
      </span>
    </a>
  );
}

const groupState = (items: Entry[]) =>
  items.some(
    (item) => item.status === "failed" || item.status === "needs_check",
  )
    ? "failed"
    : items.every((item) => item.status === "cancelled")
      ? "cancelled"
      : undefined;

function HourEntries({ items }: { items: Entry[] }) {
  return [...Map.groupBy(items, (item) => item.clipId)].map(([id, entries]) =>
    entries.length === 1 ? (
      <CalendarEntry key={id} item={entries[0]} view="week" />
    ) : (
      <div
        class="week-entry week-group"
        key={id}
        data-state={groupState(entries)}
      >
        <span class="calendar-clip-name" title={entries[0].name}>
          {entries[0].name}
        </span>
        <div class="calendar-entry-platforms">
          {entries.map((item) => (
            <CalendarEntry key={item.id} item={item} view="hour-group" />
          ))}
        </div>
      </div>
    ),
  );
}

function WeekGrid({ days, today }: { days: CalendarDay[]; today: string }) {
  const hours = days.some((day) =>
    day.items.some(({ localTime }) => Number(localTime.slice(0, 2)) < 6),
  )
    ? 0
    : 6;
  const slots = days.map((day) =>
    Map.groupBy(day.items, ({ localTime }) => Number(localTime.slice(0, 2))),
  );
  return (
    <table class="calendar-grid calendar-week" aria-label="Week schedule">
      <thead>
        <tr>
          <th scope="col">
            <span class="sr-only">Hour</span>
          </th>
          {days.map(({ date }) => (
            <th
              key={date}
              scope="col"
              aria-current={date === today ? "date" : undefined}
            >
              <time datetime={date}>
                {weekday.format(dateAt(date))} {date.slice(-2)}
              </time>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: 24 - hours }, (_, i) => {
          const hour = hours + i;
          const dropHour = String(hour).padStart(2, "0");
          return (
            <tr key={hour}>
              <th scope="row">{hour}:00</th>
              {days.map(({ date }, column) => (
                <td key={date} data-drop-date={date} data-drop-hour={dropHour}>
                  <HourEntries items={slots[column].get(hour) ?? []} />
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function MonthGrid({
  days,
  month,
  today,
}: {
  days: CalendarDay[];
  month: string;
  today: string;
}) {
  const weeks = days.length / 7;
  return (
    <table
      class="calendar-grid calendar-month"
      aria-label="Month schedule"
      style={{ "--calendar-week-count": String(weeks) }}
    >
      <thead>
        <tr>
          {days.slice(0, 7).map(({ date }) => (
            <th key={date} scope="col">
              {weekday.format(dateAt(date))}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: weeks }, (_, row) => (
          <tr key={row}>
            {days.slice(row * 7, (row + 1) * 7).map(({ date, items }) => (
              <td
                key={date}
                data-drop-date={date}
                data-outside-month={date.startsWith(month) ? undefined : ""}
                aria-current={date === today ? "date" : undefined}
              >
                <time
                  class="month-day"
                  datetime={date}
                  aria-label={fullDay.format(dateAt(date))}
                >
                  {Number(date.slice(-2))}
                </time>
                {[...Map.groupBy(items, (item) => item.clipId)].map(
                  ([clip, group]) => (
                    <div
                      key={clip}
                      class="month-clip"
                      data-state={groupState(group)}
                    >
                      <a
                        class="calendar-clip-name"
                        href={clipPath(clip)}
                        title={group[0].name}
                      >
                        {group[0].name}
                      </a>
                      <div class="calendar-entry-platforms">
                        {group.map((item) => (
                          <CalendarEntry
                            key={item.id}
                            item={item}
                            view="month"
                          />
                        ))}
                      </div>
                    </div>
                  ),
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EntryDialog({
  period,
  timeZone,
}: {
  period: CalendarPeriod;
  timeZone: string;
}) {
  return (
    <dialog id="calendar-entry" aria-labelledby="calendar-entry-title">
      <header class="dialog-header">
        <h2 id="calendar-entry-title">Post time</h2>
      </header>
      <div class="dialog-content stack">
        <p class="muted" data-entry-name=""></p>
        <form
          class="stack"
          method="post"
          action="/ui/calendar"
          id="calendar-entry-form"
        >
          <CalendarReturn period={period} />
          <input type="hidden" name="id" />
          <label class="field">
            Date and time ({timeZone})
            <input
              name="when"
              type="datetime-local"
              min={`${period.today}T00:00`}
              required
            />
          </label>
          <fieldset
            class="calendar-platforms"
            data-entry-platforms=""
            hidden
            disabled
          >
            <legend>Platforms</legend>
            {platforms.map((platform) => (
              <label class="check" key={platform}>
                <input type="checkbox" name="platform" value={platform} />
                {platformNames[platform]}
              </label>
            ))}
          </fieldset>
        </form>
        <div class="toolbar dialog-actions">
          <a class="button" data-entry-clip="" href="/">
            Open clip
          </a>
          <form method="dialog">
            <button type="submit">Cancel</button>
          </form>
          <button
            id="calendar-entry-submit"
            class="primary-action"
            type="submit"
            form="calendar-entry-form"
            name="action"
            value="move"
          >
            Move
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function Calendar({
  period,
  days,
  timeZone,
  clips,
  health,
  auto,
  error,
}: {
  period: CalendarPeriod;
  days: CalendarDay[];
  timeZone: string;
  clips: ReturnType<Posts["unscheduled"]>;
  health: Parameters<typeof OperatorStatus>[0];
  auto?: AutoFill | undefined;
  error?: string | undefined;
}) {
  const { mode, start, today } = period;
  const last = plusDays(start, 6);
  const label =
    mode === "month"
      ? monthName.format(dateAt(`${period.month}-01`))
      : `${dayNumber.format(dateAt(start))}${start.slice(0, 4) === last.slice(0, 4) ? "" : ` ${start.slice(0, 4)}`} – ${dayNumber.format(dateAt(last))} ${last.slice(0, 4)}`;
  return (
    <Layout page="Calendar" status={<OperatorStatus {...health} />}>
      <PageHeading title="Calendar" meta={`${label} · ${timeZone}`}>
        <nav class="toolbar calendar-controls" aria-label="Calendar dates">
          <a
            class="button icon-button"
            href={period.previous}
            aria-label={`Previous ${mode}`}
          >
            <Icon name="previous" />
          </a>
          <a class="button" href={period.current}>
            Today
          </a>
          <a
            class="button icon-button"
            href={period.next}
            aria-label={`Next ${mode}`}
          >
            <Icon name="next" />
          </a>
        </nav>
        <nav class="toolbar calendar-controls" aria-label="Calendar view">
          <a
            class="button"
            href={period.weekLink}
            aria-current={mode === "week" ? "page" : undefined}
          >
            Week
          </a>
          <a
            class="button"
            href={period.monthLink}
            aria-current={mode === "month" ? "page" : undefined}
          >
            Month
          </a>
        </nav>
      </PageHeading>
      {error && (
        <p class="form-error calendar-error" role="alert">
          {error}
        </p>
      )}
      <div class="calendar-workspace">
        <section
          class="calendar-schedule"
          aria-label={`${mode === "week" ? "Weekly" : "Monthly"} schedule (${timeZone})`}
        >
          <div
            class="calendar-scroll"
            role="region"
            aria-label="Schedule grid"
            tabIndex={0}
          >
            {mode === "week" ? (
              <WeekGrid days={days} today={today} />
            ) : (
              <MonthGrid days={days} today={today} month={period.month} />
            )}
          </div>
        </section>
        <div class="calendar-rail">
          <Unscheduled clips={clips} />
          {mode === "week" && (
            <AutofillPanel period={period} timeZone={timeZone} values={auto} />
          )}
          <p class="muted calendar-hint">
            Select a draft or queued post to set its time, or drag it onto the
            schedule.
          </p>
        </div>
      </div>
      <EntryDialog period={period} timeZone={timeZone} />
      <ShortcutFooter />
    </Layout>
  );
}
