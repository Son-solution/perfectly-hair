import "server-only";

/** Current instant (ms) at request time — passed to client components instead of Date.now() in render. */
export function requestNow(): number {
  return Date.now();
}

/** Today's date in the salon's time zone (YYYY-MM-DD). Call only at request time. */
export function salonToday(tz = "Europe/Berlin"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
