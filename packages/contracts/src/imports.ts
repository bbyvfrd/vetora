import { z } from 'zod'
import { Currency, MinorUnits } from './invoices.js'
import { Language } from './me.js'
import { PracticePath } from './practice.js'
import { ClientName, StaffName } from './visit-parts.js'

/**
 * A clinic's own lists brought in (spec #108; ADR 0021): its clients and their animals, then their old debts. A row
 * travels as the texts of its cells, which the API reads, and a preview says what would become of each row and writes
 * nothing. The file itself never leaves the browser.
 */

/** What an import brings in. */
export const IMPORT_KINDS = ['clients_pets', 'debts'] as const
export const ImportKind = z.enum(IMPORT_KINDS)
export type ImportKind = z.infer<typeof ImportKind>

/** The most rows of one list. */
export const IMPORT_ROWS_MAX = 5000
/** The most of a cell's text that is sent; no field takes as much. */
export const IMPORT_CELL_MAX = 200
/** The most bytes a list may take as it is sent. */
export const IMPORT_MAX_BYTES = 8 * 1024 * 1024

/** The columns that say who a client is: one with the whole name, or the names apart. */
const OWNER_FIELDS = ['ownerName', 'lastName', 'firstName', 'patronymic', 'phone'] as const

/** What a column of a list of clients and their animals may be. */
export const CLIENT_LIST_FIELDS = [
  ...OWNER_FIELDS,
  'petName',
  'species',
  'breed',
  'sex',
  'neutered',
  'birthDate',
  'colour',
  'microchip',
] as const
export type ClientListField = (typeof CLIENT_LIST_FIELDS)[number]

/** What a column of a list of debts may be. */
export const DEBT_LIST_FIELDS = [...OWNER_FIELDS, 'amount'] as const
export type DebtListField = (typeof DEBT_LIST_FIELDS)[number]

/** A cell as it is written in the list; left out when it is blank or no column holds it. */
const Cell = z.string().trim().max(IMPORT_CELL_MAX).optional()
const cells = <Field extends string>(fields: readonly Field[]) =>
  z.object(Object.fromEntries(fields.map((field) => [field, Cell])) as Record<Field, typeof Cell>)
const rows = <Row extends z.ZodType>(row: Row) => z.array(row).min(1).max(IMPORT_ROWS_MAX)

/** One row of a list of clients: an animal with its owner, or an owner alone. */
export const ClientListRow = cells(CLIENT_LIST_FIELDS)
export type ClientListRow = z.infer<typeof ClientListRow>

/**
 * Who a row names: the names of their own columns, or where there is no last name of its own, one text as last name,
 * first name, patronymic. Somebody known by one name alone has it as their last, which every client has.
 */
export function ownerNames(row: Pick<ClientListRow, 'ownerName' | 'lastName' | 'firstName' | 'patronymic'>) {
  const isApart = Boolean(row.lastName || !row.ownerName)
  const [last, first, ...others] = isApart
    ? [row.lastName, row.firstName].filter(Boolean)
    : (row.ownerName ?? '').split(/\s+/).filter(Boolean)
  return {
    lastName: last || null,
    firstName: first || null,
    patronymic: row.patronymic || others.join(' ') || null,
  }
}

/** One row of a list of debts: a client and what they owe. */
export const DebtListRow = cells(DEBT_LIST_FIELDS)
export type DebtListRow = z.infer<typeof DebtListRow>

/** Why a row is left out. */
export const ROW_ERRORS = [
  /** The field has to be there and is blank. */
  'missing',
  /** A phone, a date, a microchip, an amount or a word nobody can read. */
  'unreadable',
  'too_long',
  /** A birth date that has not come yet. */
  'in_future',
  /** The microchip is on another animal of the clinic. */
  'taken',
  /** The microchip is on another animal of the list. */
  'repeated',
  /** A debt of somebody the clinic does not have. */
  'not_found',
  /** A debt of somebody two of the clinic's clients could be. */
  'several',
  /** The client's old debt was brought in before. */
  'has_debt',
  /** An amount below zero: a client who paid ahead. */
  'below_zero',
] as const
/** What a row that is brought in had better be looked at for. */
export const ROW_WARNINGS = [
  'no_phone',
  /** Somebody else, of the clinic or of the list, has the phone. */
  'phone_shared',
  /** Somebody else, of the clinic or of the list, has the name. */
  'name_shared',
  /** The breed is added to the clinic's own. */
  'new_breed',
  /** The client was found by the phone alone. */
  'other_name',
] as const

const problems = <Field extends string>(fields: readonly Field[]) =>
  z.array(z.object({ field: z.enum(fields), code: z.enum([...ROW_ERRORS, ...ROW_WARNINGS]) }))

/** Whether a problem leaves its row out. */
export const leavesOut = ({ code }: { code: (typeof ROW_ERRORS)[number] | (typeof ROW_WARNINGS)[number] }): boolean =>
  (ROW_ERRORS as readonly string[]).includes(code)

/** New to the clinic, there already and left as it is, or said by an earlier row of the list. */
const Fate = z.enum(['new', 'known', 'repeated'])
export type RowFate = z.infer<typeof Fate>

const PreviewKey = z.string().regex(/^[0-9a-f]{64}$/)

/** POST /api/p/{practiceId}/imports/clients/preview request. */
export const ClientList = z.object({
  /** The language of the clients' documents and messages, and of the breeds the list adds. */
  language: Language,
  rows: rows(ClientListRow),
})
export type ClientList = z.infer<typeof ClientList>

/** POST /api/p/{practiceId}/imports/clients/preview response: what the list would do; nothing is written. */
export const ClientListPreview = z.object({
  /** Tells this preview from any other; the import sends it back. */
  key: PreviewKey,
  /** One for each row sent, in their order. */
  rows: z.array(
    z.object({
      /** Null for a row that is left out. */
      owner: Fate.nullable(),
      /** Null for a row that is left out, or has an owner alone. */
      patient: Fate.nullable(),
      problems: problems(CLIENT_LIST_FIELDS),
    }),
  ),
  /** How many the import would add. */
  clients: z.int().nonnegative(),
  patients: z.int().nonnegative(),
  breeds: z.int().nonnegative(),
})
export type ClientListPreview = z.infer<typeof ClientListPreview>

/** POST /api/p/{practiceId}/imports/debts/preview request. */
export const DebtList = z.object({ rows: rows(DebtListRow) })
export type DebtList = z.infer<typeof DebtList>

/** POST /api/p/{practiceId}/imports/debts/preview response: what the list would do; nothing is written. */
export const DebtListPreview = z.object({
  key: PreviewKey,
  rows: z.array(
    z.object({
      /** `repeated` is added to the same client's earlier row. Null for a row that is left out, or owes nothing. */
      debt: z.enum(['new', 'repeated']).nullable(),
      /** The clinic's client who would owe it, where the list calls them something else (`other_name`). */
      client: ClientName.nullable(),
      problems: problems(DEBT_LIST_FIELDS),
    }),
  ),
  /** How many clients would owe. */
  clients: z.int().nonnegative(),
  /** What they would owe in all, which the clinic's own total is held to. */
  totalMinor: MinorUnits.nonnegative(),
  currency: Currency,
})
export type DebtListPreview = z.infer<typeof DebtListPreview>

/** What the list was called, for the record of it. */
const FileName = z.string().trim().min(1).max(200)

/** The path of an import: a new one's id is a UUID v7 the client generates, so a retry brings in nothing twice. */
export const NewImportPath = PracticePath.extend({ importId: z.uuidv7() })
export const ImportPath = PracticePath.extend({ importId: z.uuid() })

/** PUT /api/p/{practiceId}/imports/{importId}/clients request: the rows as they were previewed. */
export const ClientImport = ClientList.extend({ fileName: FileName, key: PreviewKey })
export type ClientImport = z.infer<typeof ClientImport>

/** PUT /api/p/{practiceId}/imports/{importId}/debts request: the rows as they were previewed. */
export const DebtImport = DebtList.extend({
  fileName: FileName,
  key: PreviewKey,
  /** The total by the clinic's own books: refused when the list comes to anything else. */
  totalMinor: MinorUnits.positive(),
})
export type DebtImport = z.infer<typeof DebtImport>

/** GET /api/p/{practiceId}/imports response, and what every change to them answers. */
export const Imports = z.object({
  /** When the clinic closed the import: nothing is brought in or taken back since. Null while it is open. */
  closedAt: z.iso.datetime().nullable(),
  /** The latest first. */
  imports: z.array(
    z.object({
      id: z.uuid(),
      kind: ImportKind,
      fileName: z.string(),
      importedAt: z.iso.datetime(),
      importedBy: StaffName,
      /** When it was taken back, and by whom. */
      reverted: z.object({ at: z.iso.datetime(), by: StaffName }).nullable(),
      /** What it added: clients, or for debts the clients who owed. */
      clients: z.int().nonnegative(),
      patients: z.int().nonnegative(),
      breeds: z.int().nonnegative(),
      debtMinor: MinorUnits.nonnegative(),
      currency: Currency,
    }),
  ),
})
export type Imports = z.infer<typeof Imports>
