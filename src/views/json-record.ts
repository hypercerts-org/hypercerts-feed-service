/**
 * Parses a TEXT JSON record from HappyView.
 *
 * Returns undefined for null, missing, malformed, or JSON `null` values, and
 * passes non-string values through unchanged.
 */
export const parseJsonRecord = (value: unknown): unknown => {
  if (value === null || value === undefined) return undefined
  if (typeof value !== 'string') return value
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed === null ? undefined : parsed
  } catch {
    return undefined
  }
}
