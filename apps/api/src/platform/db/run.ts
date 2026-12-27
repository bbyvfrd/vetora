import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { CommandSession } from './command-session.js'
import type { PracticeTransaction } from './practice-transaction.js'

/**
 * One way to run a statement for code that a request and an operator command share, such as taking a delivery in: it
 * names the practice's tables unqualified, which a request's transaction resolves already and a command's once
 * its search path is the practice's schema (runInCommand()).
 * @public
 */
export type Run = <Row extends Record<string, unknown>>(statement: SQL) => Promise<Row[]>

/** @public */
export const runInRequest =
  (db: PracticeTransaction): Run =>
  async <Row extends Record<string, unknown>>(statement: SQL) =>
    (await db.execute<Record<string, unknown>>(statement)).rows as Row[]

/**
 * For the command's transaction that is open now, in the practice's schema (quoted, as activeSchema() gives it).
 * @public
 */
export async function runInCommand(session: CommandSession, schema: string): Promise<Run> {
  await session.query(`set local search_path to ${schema}, ext`)
  const dialect = new PgDialect()
  return async <Row extends Record<string, unknown>>(statement: SQL) => {
    const { sql, params } = dialect.sqlToQuery(statement)
    return (await session.query<Row>(sql, params)).rows
  }
}
