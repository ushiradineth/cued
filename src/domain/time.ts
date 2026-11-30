import { Temporal } from "@js-temporal/polyfill";
import { Problem } from "./errors";

export function localToMillis(value: string, timeZone: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))
    throw new Problem("Enter a local date and time.");
  try {
    return Temporal.PlainDateTime.from(value).toZonedDateTime(timeZone, {
      disambiguation: "reject",
    }).epochMilliseconds;
  } catch {
    throw new Problem(
      "This date or time is invalid or ambiguous in the calendar time zone.",
    );
  }
}

export function zoned(at: number, timeZone: string) {
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(
    timeZone,
  );
}

export function localDateTime(at: number, timeZone: string) {
  return zoned(at, timeZone)
    .toPlainDateTime()
    .toString({ smallestUnit: "minute" });
}

export function localDate(at: number, timeZone: string) {
  return zoned(at, timeZone).toPlainDate().toString();
}

export function plusDays(date: string, days: number) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date))
    throw new Problem("Enter a calendar date.");
  try {
    return Temporal.PlainDate.from(date).add({ days }).toString();
  } catch {
    throw new Problem("Enter a valid calendar date.");
  }
}

export function weekOf(
  value: string | undefined,
  timeZone: string,
  now = Date.now(),
) {
  const date = Temporal.PlainDate.from(
    value ? plusDays(value, 0) : localDate(now, timeZone),
  );
  return date.subtract({ days: date.dayOfWeek - 1 }).toString();
}
