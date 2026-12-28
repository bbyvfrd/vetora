import pg from 'pg'

/** How many rows each table of a schema holds, as the connection's transaction sees them; what a restore is held to. */
export async function rowsOf(client: pg.Client, schema: string): Promise<Record<string, number>> {
  const tables = await client.query<{ name: string }>(
    "select relname as name from pg_class where relkind = 'r' and relnamespace = to_regnamespace($1) order by relname",
    [pg.escapeIdentifier(schema)],
  )
  const rows: Record<string, number> = {}
  for (const { name } of tables.rows) {
    const counted = await client.query<{ rows: string }>(
      `select count(*) as rows from ${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)}`,
    )
    rows[name] = Number(counted.rows[0]?.rows)
  }
  return rows
}
