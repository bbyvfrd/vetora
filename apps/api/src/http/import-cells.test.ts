import { describe, expect, it } from 'vitest'
import { amountOf, birthDateOf, microchipOf, phoneOf, sexOf, speciesCodeOf, yesOf } from './import-cells.js'
import { ownerOf } from './list-owners.js'

/** What people write in the cells of their own lists (spec #108), in three languages. */
describe('the cells of a clinic’s own list (#109, #111)', () => {
  it.each([
    ['İt', 'dog'],
    ['СОБАКА', 'dog'],
    ['пёс', 'dog'],
    ['pisik', 'cat'],
    ['Pişik', 'cat'],
    ['котенок', 'cat'],
    ['Parrot', 'bird'],
    ['морская  свинка', 'rodent'],
    ['dragon', undefined],
  ])('reads the species %s', (text, code) => expect(speciesCodeOf(text)).toBe(code))

  it.each([
    ['M', { sex: 'male', neutered: false }],
    ['ж', { sex: 'female', neutered: false }],
    ['Erkək', { sex: 'male', neutered: false }],
    ['DİŞİ', { sex: 'female', neutered: false }],
    ['Кастрат', { sex: 'male', neutered: true }],
    ['стерилизована', { sex: 'female', neutered: true }],
    ['?', { sex: 'unknown', neutered: false }],
    ['maybe', undefined],
  ])('reads the sex %s', (text, sex) => expect(sexOf(text)).toEqual(sex))

  it.each([
    ['Bəli', true],
    ['да', true],
    ['+', true],
    ['Yox', false],
    ['нет', false],
    ['perhaps', undefined],
  ])('reads the answer %s', (text, yes) => expect(yesOf(text)).toBe(yes))

  it.each([
    ['2019-03-07', { day: '2019-03-07', estimate: false }],
    ['7.3.2019', { day: '2019-03-07', estimate: false }],
    ['07/03/19', { day: '2019-03-07', estimate: false }],
    ['07.03.98', { day: '1998-03-07', estimate: false }],
    ['03.2019', { day: '2019-03-01', estimate: true }],
    ['2019', { day: '2019-01-01', estimate: true }],
    ['31.02.2019', undefined],
    ['0019', undefined],
    ['3 years', undefined],
  ])('reads the birth date %s', (text, born) => expect(birthDateOf(text, '2026-12-27')).toEqual(born))

  it.each([
    ['1 250,50', 125050n],
    ['1250.5', 125050n],
    ['40 AZN', 4000n],
    ['12 ₼', 1200n],
    ['0', 0n],
    ['-15', -1500n],
    ['1.250', undefined],
    ['1,250.50', 125050n],
    ['1.250,50 ₼', 125050n],
    ['-1.234.567,8', -123456780n],
    ['1250 manat', 125000n],
    ['1.250', undefined],
    ['1,25.50', undefined],
    ['forty', undefined],
  ])('reads the amount %s', (text, minor) => expect(amountOf(text)).toBe(minor))

  it('reads the first phone of a cell, however it is written, and the digits of a microchip', () => {
    expect(phoneOf('050 123-45-67')).toEqual({ written: '050 123-45-67', normalised: '+994501234567' })
    expect(phoneOf('501234567')?.normalised).toBe('+994501234567')
    expect(phoneOf('ev, 0501234567; 0552223344')).toEqual({ written: '0501234567', normalised: '+994501234567' })
    expect(phoneOf('12')).toBeUndefined()
    expect(microchipOf('031 0981 0123 4567')).toBe('031098101234567')
    expect(microchipOf('0310981')).toBeUndefined()
  })

  it('reads an owner from one cell or from several, and somebody known by one name alone', () => {
    const owner = (row: Parameters<typeof ownerOf>[0]) => {
      const read = ownerOf(row)
      return 'owner' in read ? [read.owner.lastName, read.owner.firstName, read.owner.patronymic] : read.problems
    }
    expect(owner({ ownerName: 'Məmmədova Aysel Rauf qızı' })).toEqual(['Məmmədova', 'Aysel', 'Rauf qızı'])
    expect(owner({ lastName: 'Quliyev', firstName: 'Əli', ownerName: 'x y' })).toEqual(['Quliyev', 'Əli', null])
    expect(owner({ firstName: 'Aysel' })).toEqual(['Aysel', null, null])
    // A first name of its own does not push the whole name out, and a patronymic of its own joins it.
    expect(owner({ firstName: 'x', ownerName: 'Quliyev Əli', patronymic: 'Rauf' })).toEqual(['Quliyev', 'Əli', 'Rauf'])
    expect(owner({ phone: '12' })).toEqual([
      { field: 'ownerName', code: 'missing' },
      { field: 'phone', code: 'unreadable' },
    ])
    expect(owner({ ownerName: 'a'.repeat(101) })).toEqual([{ field: 'ownerName', code: 'too_long' }])
  })
})
