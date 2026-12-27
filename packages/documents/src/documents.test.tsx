import { createHash } from 'node:crypto'
import { CONSENT_SCOPES, DOCUMENT_TEMPLATE_VERSION, DocumentContents } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DocumentSheet, documentTitle } from './index.js'
import { samples } from './samples.js'

/** What the clinic prints (spec #95): what each document says in each language, without a browser. */

const logo = 'data:image/png;base64,iVBORw0KGgo='

const markup = (contents: DocumentContents, language: (typeof languages)[number], image: string | null = null) =>
  renderToStaticMarkup(<DocumentSheet contents={contents} language={language} logo={image} />)

/** The words of a sheet, one after the other, its no-break spaces as spaces. */
const textOf = (contents: DocumentContents, language: (typeof languages)[number]) =>
  markup(contents, language)
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('\u00a0', ' ')
    .replaceAll('&#x27;', "'")
    .replace(/\s+/g, ' ')

const all: DocumentContents[] = Object.values(samples)

/**
 * What the sheets of each version print, made up contents in three languages: an issued document says which version it
 * was printed from. When this fails and the change is meant, raise DOCUMENT_TEMPLATE_VERSION and add its line here.
 */
const PRINTED: Record<number, string> = {
  1: '661f8b9f743ecbaa438419d059a7bccdc2fc644de1f4636d49e85adfeac2a9b7',
  2: '6321f7c469efa4df30ffc2e9202011d2c4c3a79effc8643791ec1081595b054e',
}

describe('the template version', () => {
  it('is raised when a sheet or its words change', () => {
    const forms = CONSENT_SCOPES.map((scope) => ({ ...samples.consent_form, scope }))
    const printed = [...all, ...forms, { ...samples.invoice, isDraft: true }].flatMap((contents) =>
      languages.map((language) => markup(contents, language, logo)),
    )
    expect(createHash('sha256').update(printed.join('\n')).digest('hex')).toBe(PRINTED[DOCUMENT_TEMPLATE_VERSION])
  })
})

describe('every document', () => {
  it.each(all)('$kind: is what the contract says, in every language, with no word missing', (contents) => {
    expect(DocumentContents.parse(contents)).toEqual(contents)
    for (const language of languages) {
      const html = markup(contents, language)
      expect(html).toContain(`lang="${language}"`)
      // A key that is not there prints as itself.
      expect(textOf(contents, language)).not.toMatch(/\b(document|patient|visit|invoice|prescription|client)\.\w/)
      expect(html).not.toContain('undefined')
      // Issued, it bears no mark.
      expect(html).not.toContain('vt-sheet-mark')
    }
  })

  it.each([
    ['az', 'Qaralama'],
    ['ru', 'Черновик'],
    ['en', 'Draft'],
  ] as const)('a draft says so across the page in %s', (language, word) => {
    expect(markup({ ...samples.prescription, isDraft: true, issuedOn: null }, language)).toContain(
      `<p class="vt-sheet-mark">${word}</p>`,
    )
  })

  it.each(all)('$kind: has the clinic’s logo over its name, and its name alone without one', (contents) => {
    expect(markup(contents, 'az', logo)).toContain(`<img src="${logo}" alt=""/><p class="vt-letterhead-name">`)
    expect(markup(contents, 'az')).not.toContain('<img')
  })

  it('goes by its name, and an invoice by its number', () => {
    expect(documentTitle(samples.invoice, 'az')).toBe('Hesab-faktura № 2026-0412')
    expect(documentTitle(samples.consent_form, 'en')).toBe('Consent form')
  })
})

describe('the prescription', () => {
  it('is an A5 sheet with the weight, the owner, each medicine and the vet', () => {
    expect(markup(samples.prescription, 'az')).toContain('vt-sheet-a5')
    const az = textOf(samples.prescription, 'az')
    expect(az).toContain('Çəki 4,2 kq')
    expect(az).toContain('Məmmədova Aysel')
    expect(az).toContain('+994 50 123 45 67')
    expect(az).toContain('Meloksikam 0,5 mq/ml')
    expect(az).toContain('0,4 ml. Gündə 2 dəfə, ağızdan, 5 gün. yeməklə')
    expect(az).toContain('Leyla Həsənova')
    const en = textOf(samples.prescription, 'en')
    expect(en).toContain('0.4 ml. Twice a day, by mouth, 5 days. yeməklə')
    expect(en).toContain('0.5 tablets. Once, by mouth')
    expect(textOf(samples.prescription, 'ru')).toContain('0,5 таблетки. Однократно')
  })

  it('tells what the clinic hands over itself, and that a controlled drug needs the state form', () => {
    expect(textOf(samples.prescription, 'en')).toContain('Tramadol 50 mq Supplied by the clinic')
    expect(textOf(samples.prescription, 'en')).toContain('state form')
    const [first] = samples.prescription.medicines
    expect(textOf({ ...samples.prescription, medicines: [first] }, 'en')).not.toContain('state form')
  })
})

describe('the discharge summary', () => {
  it('says what was found, what was done, what to give at home and when to come back', () => {
    const ru = textOf(samples.discharge_summary, 'ru')
    expect(ru).toContain('Böyrək xəstəliyi (предварительный')
    expect(ru).toContain('Температура 39,8 °C')
    expect(ru).toContain('План лечения')
    expect(ru).toContain('Мелоксикам')
    expect(ru).toContain('Следующий приём 15.10.2026, 10:30. Осмотр')
  })

  it('leaves out the parts with nothing in them', () => {
    const bare = {
      ...samples.discharge_summary,
      diagnoses: [],
      treatment: ' ',
      recommendations: '',
      medicines: [],
      nextVisit: null,
    }
    const en = textOf(bare, 'en')
    for (const title of ['Diagnosis', 'Treatment', 'Recommendations', 'Next visit']) expect(en).not.toContain(title)
  })
})

describe('the invoice', () => {
  it('says the lines, the discount without its reason, what was paid and what is owed', () => {
    const az = textOf(samples.invoice, 'az')
    expect(az).toContain('№ 2026-0412')
    expect(az).toContain('Endirim: 10%')
    expect(az).not.toContain('daimi müştəri')
    expect(az).toContain('1 125,00')
    expect(az).toContain('Cəmi 1 175,00 ₼')
    expect(az).toContain('Ödənilib 1 000,00 ₼')
    expect(az).toContain('Borc 175,00 ₼')
    expect(az).toContain('Seriya: A1234')
    expect(textOf(samples.invoice, 'en')).toContain('Balance due AZN 175.00')
  })

  it('ends at what was paid when nothing is owed', () => {
    const paid = { ...samples.invoice, paidMinor: 117_500, remainderMinor: 0 }
    expect(textOf(paid, 'en')).toContain('Paid AZN 1,175.00')
    expect(textOf(paid, 'en')).not.toContain('Balance due')
  })

  it('shows a discount on the whole invoice under its lines, which stand at their price', () => {
    const lines = samples.invoice.lines.map((line) => ({ ...line, discount: null }))
    const whole = { ...samples.invoice, lines, discount: { percent: null, amountMinor: 12_500, reason: 'x' } }
    const en = textOf(whole, 'en')
    expect(en).toContain('1,250.00 1,250.00')
    expect(en).toContain('Subtotal AZN 1,300.00')
    expect(en).toContain('Discount: AZN 125.00')
  })

  it('names nobody on a sale to nobody', () => {
    const sale = { ...samples.invoice, client: null, patient: null, veterinarian: null }
    expect(textOf(sale, 'en')).not.toContain('Patient')
  })
})

describe('the vaccination certificate', () => {
  it('identifies the animal in full and says which vaccination was given elsewhere', () => {
    const en = textOf(samples.vaccination_certificate, 'en')
    expect(en).toContain('900 123 456 789 012')
    expect(en).toContain('about 2 Mar 2023')
    expect(en).toContain('Rabies Nobivac Rabies A1234 12 Oct 2027 Leyla Həsənova')
    expect(en).toContain('1 Oct 2025 Rabies Given elsewhere')
    expect(en).toContain('does not replace the veterinary passport')
  })

  it('leaves out what is not known', () => {
    const patient = { ...samples.invoice.patient, breed: null, colour: null, microchipNumber: null, birthDate: null }
    const en = textOf({ ...samples.vaccination_certificate, patient }, 'en')
    for (const title of ['Breed', 'Colour', 'Microchip', 'Date of birth']) expect(en).not.toContain(title)
  })
})

describe('the consent form', () => {
  it.each([
    ['surgery', 'Operation', 'what the operation is for'],
    ['anaesthesia', 'Sedation or anaesthesia', 'when it last ate'],
    ['procedure', 'Procedure', 'what the procedure is for'],
    ['euthanasia', 'Euthanasia', 'cannot be undone'],
  ] as const)('carries the statement of its scope: %s', (scope, name, statement) => {
    const en = textOf({ ...samples.consent_form, scope }, 'en')
    expect(en).toContain(`Consent to ${name}`)
    expect(en).toContain('What will be done Sol ön pəncədə absesin açılması')
    expect(en).toContain(statement)
    expect(en).toContain('Owner or their representative Full name and signature')
  })

  it('keeps the lines of what will be done', () => {
    const html = markup({ ...samples.consent_form, procedure: 'Kastrasiya\nDiş daşı' }, 'az')
    expect(html).toContain('<span class="vt-psec-text">Kastrasiya\nDiş daşı</span>')
  })
})
