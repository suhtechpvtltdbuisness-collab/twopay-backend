export const IST = '+05:30';
const OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;

/** The last `count` calendar days in India, oldest first, and the instant the first one began. */
export function istDays(count, now = Date.now()) {
  const todayStart = Math.floor((now + OFFSET_MS) / DAY_MS) * DAY_MS;
  const first = todayStart - (count - 1) * DAY_MS;
  return {
    since: new Date(first - OFFSET_MS),
    days: Array.from({ length: count }, (_, i) => new Date(first + i * DAY_MS).toISOString().slice(0, 10)),
  };
}
