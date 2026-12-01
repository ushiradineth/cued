import { Temporal } from "@js-temporal/polyfill";
import { localDate, plusDays, weekOf } from "../domain/time";
import type { Posts } from "../domain/posts";

export const weekPath = (date: string) =>
  `/calendar?week=${encodeURIComponent(date)}`;
export const monthPath = (date: string) =>
  `/calendar?month=${encodeURIComponent(date.slice(0, 7))}`;

export function calendarPeriod(
  query: URLSearchParams,
  timeZone: string,
  now = Date.now(),
) {
  const today = localDate(now, timeZone);
  const month = query.get("month");
  if (month !== null) {
    const first = Temporal.PlainDate.from(plusDays(`${month}-01`, 0));
    const start = weekOf(first.toString(), timeZone);
    const last = first.add({ months: 1 }).subtract({ days: 1 });
    return {
      mode: "month" as const,
      start,
      count:
        Temporal.PlainDate.from(start).until(last).days + 8 - last.dayOfWeek,
      month,
      today,
      previous: monthPath(first.subtract({ months: 1 }).toString()),
      next: monthPath(first.add({ months: 1 }).toString()),
      current: monthPath(today),
      weekLink: weekPath(today.startsWith(month) ? today : first.toString()),
      monthLink: monthPath(first.toString()),
    };
  }
  const date = query.get("week") || today;
  const start = weekOf(date, timeZone);
  return {
    mode: "week" as const,
    start,
    count: 7,
    today,
    previous: weekPath(plusDays(date, -7)),
    next: weekPath(plusDays(date, 7)),
    current: weekPath(today),
    weekLink: weekPath(date),
    monthLink: monthPath(date),
  };
}

export type CalendarPeriod = ReturnType<typeof calendarPeriod>;
export type CalendarDay = ReturnType<Posts["calendar"]>[number];
export const autofillTime = "18:00";
