import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { relations } from './index.js'
import type { PracticeTransaction } from './practice-transaction.js'

/**
 * Read every practice, or the one with a code, in turn as vetora_backup (spec 0002, "Security model"): one read only
 * transaction each, with the practice's schema on its path, for a command that counts across clinics (#121). Undefined
 * when no practice has the code.
 */
export async function readPractices<T>(
  { url, command, practiceCode }: { url: string; command: string; practiceCode?: string },
  read: (tx: PracticeTransaction, practice: { slug: string }) => Promise<T>,
): Promise<T[] | undefined> {
  const client = new pg.Client({ connectionString: url, application_name: `vetora-${command}` })
  await client.connect()
  try {
    const { rows: practices } = await client.query<{ slug: string; schema: string }>(
      `select slug, schema_name as schema from control.practice
        where status <> 'provisioning' and ($1::text is null or slug = $1) order by slug`,
      [practiceCode ?? null],
    )
    if (practiceCode && practices.length === 0) return undefined
    const db = drizzle({ client, relations })
    const results: T[] = []
    for (const { slug, schema } of practices) {
      const result = await db.transaction(
        async (tx) => {
          await tx.execute(sql`set local search_path to ${sql.identifier(schema)}, ext`)
          return read(tx, { slug })
        },
        { accessMode: 'read only' },
      )
      results.push(result)
    }
    return results
  } finally {
    await client.end()
  }
}
