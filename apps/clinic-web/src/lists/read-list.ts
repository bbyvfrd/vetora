import { headingField } from './headings'

/**
 * A clinic's own list read in the browser (spec #108; ADR 0021): the first sheet of an Excel workbook, or a CSV. Every
 * cell becomes its text, a date as `YYYY-MM-DD`; the API reads what it says. The file itself is sent nowhere.
 */

/** A row of the list, with its number as Excel shows it. */
export type ListedRow = { number: number; cells: string[] }
/** A column with anything in it: where it stands, what it is called, and the first thing written under that. */
export type ListColumn = { at: number; heading: string; example: string }
export type List = { fileName: string; columns: ListColumn[]; rows: ListedRow[] }

/** Why a file cannot be read: an old workbook, a CSV in an old encoding, nothing in it, or not a list at all. */
export type ListProblem = 'oldWorkbook' | 'encoding' | 'empty' | 'notList'

/** What the picker offers: an old workbook too, so that choosing one says what to do about it. */
export const LIST_TYPES = '.xlsx,.csv,.txt,.xls'

const textOf = (cell: string | number | boolean | Date | null): string => {
  if (cell === null) return ''
  if (cell instanceof Date) return cell.toISOString().slice(0, 10)
  if (typeof cell === 'boolean') return cell ? '1' : '0'
  // A sum Excel worked out has a tail no one sees: 12.300000000000001.
  if (typeof cell === 'number') return String(Number.isInteger(cell) ? cell : Number(cell.toPrecision(12)))
  return cell.trim()
}

/** Excel writes a CSV with semicolons where a comma is the decimal mark, which is most of the world. */
function delimiterOf(text: string): string {
  // A title above the headings may have none, so the lines after it count too.
  const lines = text.replace(/"[^"]*"/g, '').split('\n', 10)
  const count = (mark: string) => Math.max(...lines.map((line) => line.split(mark).length))
  return [';', '\t', ','].reduce((best, mark) => (count(mark) > count(best) ? mark : best))
}

/** The cells of a CSV (RFC 4180): quotes may hold the delimiter, a line's end and, doubled, themselves. */
export function csvRows(csv: string): string[][] {
  const text = csv.replace(/\r\n?/g, '\n')
  const delimiter = delimiterOf(text)
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  const endCell = () => {
    rows.at(-1)?.push(cell.trim())
    cell = ''
  }
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (quoted) {
      if (char !== '"') cell += char
      else if (text[at + 1] === '"') {
        cell += '"'
        at++
      } else quoted = false
    } else if (char === '"' && cell.trim() === '') {
      cell = ''
      quoted = true
    } else if (char === delimiter) endCell()
    else if (char === '\n') {
      endCell()
      rows.push([])
    } else cell += char
  }
  endCell()
  return rows
}

/** The row the columns are named in: the one with the most headings anybody knows, among the first of the sheet. */
function headingsAt(rows: string[][]): number {
  const known = rows.slice(0, 10).map((cells) => cells.filter((cell) => headingField(cell) !== undefined).length)
  const most = Math.max(...known)
  return most > 0 ? known.indexOf(most) : rows.findIndex((cells) => cells.some(Boolean))
}

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b
const isOldOffice = (bytes: Uint8Array) => bytes[0] === 0xd0 && bytes[1] === 0xcf

async function rowsOf(file: File): Promise<string[][] | ListProblem> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (isOldOffice(bytes)) return 'oldWorkbook'
  if (isZip(bytes)) {
    const { readSheet } = await import('read-excel-file/universal')
    return readSheet(file).then(
      (rows) => rows.map((cells) => cells.map(textOf)),
      () => 'notList' as const,
    )
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return 'encoding'
  }
  // A PDF, a picture's text or a page saved from a browser holds what no list does.
  return text.includes('\0') || text.startsWith('%PDF') ? 'notList' : csvRows(text)
}

export async function readList(file: File): Promise<List | ListProblem> {
  const rows = await rowsOf(file)
  if (typeof rows === 'string') return rows
  const at = headingsAt(rows)
  const headings = rows[at] ?? []
  const listed = rows
    .map((cells, index) => ({ number: index + 1, cells }))
    .slice(at + 1)
    .filter(({ cells }) => cells.some(Boolean))
  if (at < 0 || listed.length === 0) return 'empty'
  const width = listed.reduce((most, { cells }) => Math.max(most, cells.length), headings.length)
  const columns = Array.from({ length: width }, (_, index) => ({
    at: index,
    heading: headings[index] ?? '',
    example: listed.find(({ cells }) => cells[index])?.cells[index] ?? '',
  })).filter(({ heading, example }) => heading || example)
  return { fileName: file.name, columns, rows: listed }
}

/** A list with its headings and nothing under them, for Excel: the mark in front says it is UTF-8. */
export const blankList = (headings: string[]) =>
  new Blob([`\uFEFF${headings.map((heading) => `"${heading.replaceAll('"', '""')}"`).join(';')}\r\n`], {
    type: 'text/csv;charset=utf-8',
  })
