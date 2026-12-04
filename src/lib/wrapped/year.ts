/**
 * The year a wrapped story covers by default. Wrapped season runs through
 * January, so during January the story is still last year's: on Jan 5 the
 * current year is five days old and nearly empty.
 */
export function defaultWrappedYear(now: Date = new Date()): number {
  const year = now.getUTCFullYear()
  return now.getUTCMonth() === 0 ? year - 1 : year
}
