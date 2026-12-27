import { asc, desc, eq } from 'drizzle-orm'
import { location, practiceSettings } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { asRead, holds } from '../../platform/rows.js'

/** The clinic's own details and its branches, as their manager keeps them (spec #100, stories 8 to 10; #104). */

type SettingsRow = typeof practiceSettings.$inferSelect
type ClinicChange = Pick<SettingsRow, 'displayName' | 'legalName' | 'address' | 'phone' | 'taxId' | 'lockAfterMinutes'>
type BranchInput = Pick<typeof location.$inferSelect, 'name' | 'address' | 'phone'>

/** The details as they stand, and the branches in use, the default one first. */
export async function clinicSettings() {
  const { db } = practiceContext()
  const [settings] = await db
    .select({
      displayName: practiceSettings.displayName,
      legalName: practiceSettings.legalName,
      address: practiceSettings.address,
      phone: practiceSettings.phone,
      taxId: practiceSettings.taxId,
      lockAfterMinutes: practiceSettings.lockAfterMinutes,
      version: practiceSettings.version,
      logoHash: practiceSettings.logoHash,
      language: practiceSettings.defaultLanguage,
    })
    .from(practiceSettings)
  if (!settings) throw new Error('the practice has no settings row')
  const branches = await db
    .select({
      id: location.id,
      name: location.name,
      address: location.address,
      phone: location.phone,
      isDefault: location.isDefault,
      version: location.version,
    })
    .from(location)
    .where(eq(location.active, true))
    .orderBy(desc(location.isDefault), asc(location.name), asc(location.id))
  return { ...settings, branches }
}

/** Every branch by name, the default one first; one no longer in use too, `active` false, whose records stand. */
export async function branchNames() {
  const { db } = practiceContext()
  return db
    .select({ id: location.id, name: location.name, active: location.active })
    .from(location)
    .orderBy(desc(location.isDefault), asc(location.name), asc(location.id))
}

/** Change the details, for what is printed from now on. */
export async function changeClinic(change: ClinicChange, version: number): Promise<'saved' | 'stale'> {
  const { db } = practiceContext()
  const [stored] = await db.select({ version: practiceSettings.version }).from(practiceSettings).for('update')
  if (stored?.version !== version) return 'stale'
  await db.update(practiceSettings).set(change)
  return 'saved'
}

/** Whether another branch goes by the name. Asked with the settings locked, so that two managers cannot both take it. */
async function nameTaken(id: string, name: string): Promise<boolean> {
  const { db } = practiceContext()
  await db.select({ id: practiceSettings.id }).from(practiceSettings).for('update')
  const branches = await db.select({ id: location.id, name: location.name }).from(location)
  return branches.some((branch) => branch.id !== id && asRead(branch.name) === asRead(name))
}

/** Add a branch. The same again changes nothing; its id for another is `taken`. */
export async function addBranch(
  id: string,
  branch: BranchInput,
): Promise<'added' | 'existing' | 'taken' | 'name-taken'> {
  const { db } = practiceContext()
  if (await nameTaken(id, branch.name)) return 'name-taken'
  const added = await db
    .insert(location)
    .values({ id, ...branch })
    .onConflictDoNothing({ target: location.id })
    .returning({ id: location.id })
  if (added.length > 0) return 'added'
  const [stored] = await db.select().from(location).where(eq(location.id, id))
  return holds(stored, branch) ? 'existing' : 'taken'
}

/** Change what a branch is called and where it is, for what is printed from now on. */
export async function changeBranch(
  { id, version }: { id: string; version: number },
  branch: BranchInput,
): Promise<'saved' | 'missing' | 'stale' | 'name-taken'> {
  const { db } = practiceContext()
  if (await nameTaken(id, branch.name)) return 'name-taken'
  const [stored] = await db
    .select({ version: location.version })
    .from(location)
    .where(eq(location.id, id))
    .for('update')
  if (!stored) return 'missing'
  if (stored.version !== version) return 'stale'
  await db.update(location).set(branch).where(eq(location.id, id))
  return 'saved'
}
