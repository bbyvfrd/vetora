import { describe, expect, it } from 'vitest'
import { formatDate, formatNumber, type Lang, parseNumber } from './format.js'

const languages: Lang[] = ['az', 'ru', 'en']

describe('parseNumber', () => {
  it.each(languages)('reads back in %s what formatNumber writes in it', (locale) => {
    for (const value of [0.001, 0.125, 0.5, 1.5, 14, 999, 1000, 1200, 1500, 1234.567, 22000, 1234567, -1200, -0.5]) {
      expect(parseNumber(formatNumber(value, { locale }), locale)).toBe(value)
    }
  })

  it('takes a lone comma as the decimal mark, but for whole thousands in English', () => {
    expect(parseNumber('0,5', 'en')).toBe(0.5)
    expect(parseNumber('0,125', 'en')).toBe(0.125)
    expect(parseNumber('1,25', 'en')).toBe(1.25)
    expect(parseNumber('1,500', 'en')).toBe(1500)
    expect(parseNumber('1,500', 'az')).toBe(1.5)
    expect(parseNumber('1,500', 'ru')).toBe(1.5)
  })

  it('refuses what is no number', () => {
    for (const text of ['', 'abc', '1,2,3', '1.2.3', ',5', '5,']) expect(parseNumber(text, 'en')).toBeNull()
  })
})

describe('formatDate', () => {
  it('writes a weekday alone with a capital, for the title of a day in a week', () => {
    const written = languages.map((locale) => formatDate('2026-10-12', { style: 'weekdayAlone', locale }))
    expect(written).toEqual(['Bazar ertəsi', 'Понедельник', 'Monday'])
  })
})
