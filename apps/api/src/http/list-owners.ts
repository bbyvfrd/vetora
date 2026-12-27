import { type ClientListRow, folded, NAME_MAX, ownerNames } from '@vetora/contracts'
import { type ClientName, clientsToMatch } from '../modules/client/index.js'
import { isTooLong, phoneOf } from './import-cells.js'

/**
 * The owner a row of a clinic's own list names (spec #108), and the clinic's clients they could be. One phone and one
 * name is one person; a phone alone is a family's, and a name alone is anybody's.
 */

export type ListOwner = {
  lastName: string
  firstName: string | null
  patronymic: string | null
  phone: { written: string; normalised: string } | null
}

type OwnerCells = Pick<ClientListRow, 'ownerName' | 'lastName' | 'firstName' | 'patronymic' | 'phone'>
type OwnerProblem = { field: keyof OwnerCells; code: 'missing' | 'unreadable' | 'too_long' }

/** Who a row names, or what is wrong with it. */
export function ownerOf(row: OwnerCells): { owner: ListOwner } | { problems: OwnerProblem[] } {
  const { lastName, firstName, patronymic } = ownerNames(row)
  const phone = row.phone ? phoneOf(row.phone) : null
  const problems: OwnerProblem[] = []
  if (!lastName) problems.push({ field: 'ownerName', code: 'missing' })
  if ([lastName, firstName, patronymic].some((name) => isTooLong(name, NAME_MAX))) {
    problems.push({ field: 'ownerName', code: 'too_long' })
  }
  if (phone === undefined) problems.push({ field: 'phone', code: 'unreadable' })
  if (!lastName || phone === undefined || problems.length > 0) return { problems }
  return { owner: { lastName, firstName, patronymic, phone } }
}

/** A name as two lists are matched by it; the patronymic is often left out, so it tells nobody apart. */
const nameKey = (who: { lastName: string | null; firstName: string | null }) =>
  folded(`${who.lastName ?? ''} ${who.firstName ?? ''}`)

export const ownerKeys = (owner: ListOwner) => ({ name: nameKey(owner), phone: owner.phone?.normalised ?? null })

/** People by the phone and the name together, and by each alone. */
export class People<Id> {
  private readonly byBoth = new Map<string, Id[]>()
  private readonly byPhone = new Map<string, Id[]>()
  private readonly byName = new Map<string, Id[]>()

  add(id: Id, { name, phones }: { name: string; phones: readonly string[] }) {
    const put = (map: Map<string, Id[]>, key: string) => map.set(key, [...(map.get(key) ?? []), id])
    put(this.byName, name)
    for (const phone of new Set(phones)) {
      put(this.byPhone, phone)
      put(this.byBoth, `${phone} ${name}`)
    }
    if (phones.length === 0) put(this.byBoth, ` ${name}`)
  }

  /** Those of this phone and this name; with no phone, those of this name who have none either. */
  same({ name, phone }: { name: string; phone: string | null }): Id[] {
    return this.byBoth.get(`${phone ?? ''} ${name}`) ?? []
  }

  atPhone(phone: string | null): Id[] {
    return (phone && this.byPhone.get(phone)) || []
  }

  named(name: string): Id[] {
    return this.byName.get(name) ?? []
  }
}

/** The clinic's clients, to find a list's people among, and what each is called there. */
export async function clinicPeople() {
  const people = new People<string>()
  const names = new Map<string, ClientName>()
  for (const { phones, ...name } of await clientsToMatch()) {
    people.add(name.id, { name: nameKey(name), phones })
    names.set(name.id, name)
  }
  return { people, names }
}
