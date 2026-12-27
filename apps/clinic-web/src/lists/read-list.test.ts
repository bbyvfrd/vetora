import { CLIENT_LIST_FIELDS, DEBT_LIST_FIELDS } from '@vetora/contracts'
import { languages, resources } from '@vetora/i18n'
import { describe, expect, it } from 'vitest'
import workbookUrl from './clients.xlsx?url&inline'
import { columnsOf, headingField } from './headings'
import { blankList, csvRows, type List, readList } from './read-list'

/** What a clinic's own file says (#109; spec #108, stories 1 and 2; ADR 0021). */

const csv = (text: string | Uint8Array<ArrayBuffer>, name = 'list.csv') => new File([text], name)
const read = async (file: File) => (await readList(file)) as List

describe('reading a list', () => {
  it('takes the first sheet of a workbook, under a title and an empty row, with the row numbers of Excel', async () => {
    const workbook = new File([await (await fetch(workbookUrl)).blob()], 'clients.xlsx')
    const { fileName, columns, rows } = await read(workbook)
    expect(fileName).toBe('clients.xlsx')
    expect(columns.map(({ heading }) => heading)).toEqual([
      '№',
      'Sahibin tam adı',
      'Mobil nömrə',
      'Ləqəb',
      'Növ',
      'Cins',
      'Doğum tarixi',
      'Çəki, kq',
      'Qeyd',
    ])
    expect(columns.find(({ heading }) => heading === 'Doğum tarixi')?.example).toBe('2021-03-14')
    expect(rows).toEqual([
      { number: 4, cells: ['1', 'Əliyeva Aygün', '050 123 45 67', 'Ağca', 'pişik', 'Van', '', '3.6', ''] },
      {
        number: 5,
        cells: ['2', 'Məmmədov Rəşad', '994552223344', 'Rex', 'it', 'Alabay', '2021-03-14', '41.2', 'aqressiv'],
      },
      { number: 7, cells: ['3', 'Məmmədov Rəşad', '994552223344', 'Bella', 'it', 'Labrador', '2019', '0.3', '1'] },
    ])
  })

  it.each([
    ['a semicolon', 'Owner;Phone;Pet\r\nAliyev, Rauf;050;Rex\r\n'],
    ['a comma', 'Owner,Phone,Pet\n"Aliyev, Rauf",050,Rex'],
    ['a tab', '\uFEFFOwner\tPhone\tPet\nAliyev, Rauf\t050\tRex'],
  ])('reads a CSV cut by %s', async (_, text) => {
    const { columns, rows } = await read(csv(text))
    expect(columns.map(({ heading }) => heading)).toEqual(['Owner', 'Phone', 'Pet'])
    expect(rows).toEqual([{ number: 2, cells: ['Aliyev, Rauf', '050', 'Rex'] }])
  })

  it('finds the delimiter under a title, and the lines of a file with an old Mac’s ends', async () => {
    const { rows } = await read(csv('Müştərilər; 2026\rOwner,Phone,Pet\rAliyev,050,Rex\r'))
    expect(rows).toEqual([{ number: 3, cells: ['Aliyev', '050', 'Rex'] }])
  })

  it('keeps the quotes, the delimiters and the line ends inside a quoted cell', () => {
    expect(csvRows('a;b\n"one; ""two""\nthree"; x ')).toEqual([
      ['a', 'b'],
      ['one; "two"\nthree', 'x'],
    ])
  })

  it('names a column with cells and no heading by where it stands, and leaves out one with neither', async () => {
    const { columns } = await read(csv('Owner;;\nAliyev;;050'))
    expect(columns).toEqual([
      { at: 0, heading: 'Owner', example: 'Aliyev' },
      { at: 2, heading: '', example: '050' },
    ])
  })

  it('says why a file is not a list it can read', async () => {
    const bytes = (...some: number[]) => new Uint8Array(some)
    expect(await readList(csv(bytes(0xd0, 0xcf, 0x11, 0xe0), 'old.xls'))).toBe('oldWorkbook')
    // "Əliyev" and the like in the Windows alphabets of old: no UTF-8.
    expect(await readList(csv(bytes(0x4f, 0x3b, 0xc0, 0xeb, 0xe8)))).toBe('encoding')
    expect(await readList(csv('Owner;Phone\n;\n'))).toBe('empty')
    expect(await readList(csv(''))).toBe('empty')
    expect(await readList(csv('%PDF-1.7'))).toBe('notList')
    expect(await readList(csv(bytes(0x50, 0x4b, 3, 4), 'photos.zip'))).toBe('notList')
  })
})

describe('knowing the columns by their headings', () => {
  it.each(languages)('knows every heading of the blank list in %s', async (language) => {
    const names = resources[language].translation.import.field
    for (const fields of [CLIENT_LIST_FIELDS, DEBT_LIST_FIELDS]) {
      const blank = await blankList(fields.map((field) => names[field])).text()
      expect(csvRows(blank)[0]?.map((heading) => headingField(heading.replace('\uFEFF', '')))).toEqual(fields)
    }
  })

  it('does not mind the case, the marks, what is in brackets, and the letters a keyboard lacks', () => {
    expect(headingField('  TELEFON (mobil) ')).toBe('phone')
    expect(headingField('Ф.И.О. владельца')).toBe('ownerName')
    expect(headingField('Mikrocip nomresi')).toBe('microchip')
    expect(headingField('Qeyd')).toBeUndefined()
  })

  it('takes the first column of a field, and none for a field the kind of list does not have', () => {
    const listed = ['Клиент', 'Телефон', 'Телефон 2', 'Телефон', 'Долг'].map((heading, at) => ({ at, heading }))
    expect(columnsOf(listed, DEBT_LIST_FIELDS)).toEqual({ ownerName: 0, phone: 1, amount: 4 })
    expect(columnsOf(listed, CLIENT_LIST_FIELDS)).toEqual({ ownerName: 0, phone: 1 })
  })
})
