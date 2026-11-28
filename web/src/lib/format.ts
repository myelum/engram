/**
 * Pure formatting helpers for Europe/Bucharest timestamps, binary byte sizes, and grouped integers.
 */

const BUCHAREST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Bucharest",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** Formats a UTC Unix timestamp in `HH:MM:SS` Europe/Bucharest time. */
export function formatBucharestTime(unixSecs: number): string {
  return BUCHAREST_TIME_FMT.format(new Date(unixSecs * 1000));
}

/** Formats byte sizes cleanly (`292 KiB`, `53.3 MiB`). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Formats large integers with locale grouping (`73,303`). */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}
