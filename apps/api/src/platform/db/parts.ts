/**
 * Rows in parts of a size one statement takes: Postgres counts at most 65,535 values in one, and an import writes
 * thousands of rows (ADR 0021).
 * @public
 */
export function* inParts<Row>(rows: readonly Row[], size = 500): Generator<Row[]> {
  for (let from = 0; from < rows.length; from += size) yield rows.slice(from, from + size)
}
