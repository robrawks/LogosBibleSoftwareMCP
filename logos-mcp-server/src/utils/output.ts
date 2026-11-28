/** Output format a read tool can return: human-readable text or structured JSON. */
export type OutputFormat = "text" | "json";

/** Largest `limit` honored in JSON mode (design doc 2.5). */
export const MAX_JSON_LIMIT = 1000;

/**
 * A caller-supplied row count made safe to use: a whole number of at least 1,
 * or the default when it is missing, zero, negative or not a usable number.
 * SQLite rejects a fractional LIMIT ("datatype mismatch") and reads a negative
 * one as "no limit", so neither may reach a query. Zero and negative values
 * fall back to the default rather than to one row: some callers send 0 or -1
 * to mean "no particular limit", and a single row would look like the only
 * result there is.
 *
 * @param limit - The caller's requested limit, if any.
 * @param defaultLimit - The value to use when none is given.
 * @returns The limit to apply.
 */
export function sanitizeLimit(limit: number | undefined, defaultLimit: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return defaultLimit;
  const whole = Math.floor(limit);
  return whole >= 1 ? whole : defaultLimit;
}

/**
 * The row limit a read tool should use: the caller's value or the tool's
 * default, capped at {@link MAX_JSON_LIMIT} when returning JSON. Text mode
 * keeps its old behavior (no cap).
 *
 * @param limit - The caller's requested limit, if any.
 * @param defaultLimit - The tool's default limit.
 * @param format - The requested output format.
 * @returns The limit to apply.
 */
export function resolveLimit(
  limit: number | undefined,
  defaultLimit: number,
  format: OutputFormat | undefined
): number {
  const value = sanitizeLimit(limit, defaultLimit);
  return format === "json" ? Math.min(value, MAX_JSON_LIMIT) : value;
}

/**
 * Pretty-printed JSON for a text content block.
 *
 * @param data - Any JSON-serializable value.
 * @returns The value serialized with two-space indentation.
 */
export function toJsonText(data: unknown): string {
  return JSON.stringify(data, null, 2);
}
