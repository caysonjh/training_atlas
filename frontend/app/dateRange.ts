/** Calendar days in the viewer's time zone, as YYYY-MM-DD. An empty string leaves that side open. */
export type DateRange = { from: string; to: string };

export const ALL_DATES: DateRange = { from: "", to: "" };

function localMidnight(day: string, offsetDays = 0): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date + offsetDays);
}

export function isFiltered(range: DateRange): boolean {
  return Boolean(range.from || range.to);
}

export function isBackwards(range: DateRange): boolean {
  return Boolean(range.from && range.to && range.from > range.to);
}

export function isInRange(range: DateRange, time: Date): boolean {
  if (range.from && time < localMidnight(range.from)) return false;
  return !range.to || time < localMidnight(range.to, 1);
}

/** Query parameters for the API, whose range includes `start` and excludes `end`. */
export function rangeParams(range: DateRange): URLSearchParams {
  const params = new URLSearchParams();
  if (range.from) params.set("start", localMidnight(range.from).toISOString());
  if (range.to) params.set("end", localMidnight(range.to, 1).toISOString());
  return params;
}

export function coveragePath(range: DateRange): string {
  return isFiltered(range) ? `/map/coverage?${rangeParams(range)}` : "/map/coverage";
}
