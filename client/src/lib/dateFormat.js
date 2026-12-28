/** Formats a "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (also "YYYY-MM-DDTHH:MM…")
 * string as "DD-MM-YY" / "DD-MM-YY HH:MM". Empty values pass through, and
 * anything not in that shape is returned unchanged. */
export function fmtDdMmYy(value) {
  if (!value) return value;
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!m) return value;
  const date = `${m[3]}-${m[2]}-${m[1].slice(2)}`;
  return m[4] ? `${date} ${m[4]}` : date;
}
