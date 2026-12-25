import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import {
  calculateDose,
  type DoseBasis,
  type Invoice,
  type Me,
  type NewDispense,
  type NewDoseCalculation,
  type NewPrescriptionLine,
  type Prescription,
  type Products,
  type Services,
  type StockUnit,
  type UsableLots,
  type Visit,
} from '@vetora/contracts'
import type { Mock } from 'vitest'
import { type Answer, meOf, problemAnswer, stubApi } from '../test-support'

/**
 * What the Prescription card's page tests share (#43, #44, #45): a visit, its products, a fake of the prescription routes,
 * and how a person finds the card and opens its form.
 */

/** What stands between a number and its noun or unit (formats.md, Units). */
export const NBSP = '\u00a0'
export const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
export const visitId = '019a3f00-0000-7000-8000-0000000000f1'
const visitPath = `${practicePath}/visits/${visitId}`

/** A draft visit of Şəkər, started by Leyla at 09:05 in Baku. */
const visit: Visit = {
  id: visitId,
  status: 'draft',
  version: 1,
  startedAt: '2026-10-27T05:05:00.000Z',
  finalisedAt: null,
  veterinarian: { id: me.id, displayName: 'Leyla Həsənova' },
  patient: {
    id: '019a3f00-0000-7000-8000-0000000000e1',
    name: 'Şəkər',
    species: { az: 'Pişik', ru: 'Кошка', en: 'Cat' },
    breed: null,
    sex: 'female',
    isNeutered: true,
    birthDate: '2022-03-01',
    birthDateIsEstimate: false,
  },
  owner: {
    id: '019a3f00-0000-7000-8000-00000000c1e1',
    firstName: 'Aysel',
    lastName: 'Məmmədova',
    patronymic: null,
    phone: null,
    balance: null,
  },
  note: { reasonForVisit: '', anamnesis: '', examination: '', diagnosis: '', treatment: '', recommendations: '' },
}

/** A tablet, an eye drop sold in bottles of 5 ml, and gauze, which nobody prescribes. */
export const products: Products['products'] = [
  {
    id: '019a3f00-0000-7000-8000-0000000007a1',
    names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
    kind: 'drug',
    stockUnit: 'tablet',
    packSize: null,
    strength: '250 mg',
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a2',
    names: { az: 'Göz damcısı', ru: 'Глазные капли', en: 'Eye drops' },
    kind: 'drug',
    stockUnit: 'ml',
    packSize: 5,
    strength: null,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a3',
    names: { az: 'Tənzif', ru: 'Марля', en: 'Gauze' },
    kind: 'consumable',
    stockUnit: 'piece',
    packSize: null,
    strength: null,
  },
]

type Line = Prescription['lines'][number]

/** What the calculator starts from unless a test says otherwise: a drug with no concentration, so a dose is typed. */
export const noBasis: DoseBasis = { weight: null, concentration: null, doses: [] }

/** A line's calculation as the API works it out, from what it reads itself. */
function calculationOf(
  asked: NewDoseCalculation | undefined,
  { weight, concentration }: DoseBasis,
  stockUnit: StockUnit,
) {
  if (!asked || !weight || !concentration) return null
  const result = calculateDose({
    weightKg: weight.kg,
    dosePerKg: asked.perKg,
    doseUnit: asked.unit,
    concentration: concentration.amount,
    concentrationUnit: concentration.unit,
    stockUnit,
  })
  return result
    ? { perKg: asked.perKg, unit: asked.unit, weightKg: weight.kg, concentration, amount: result.amount }
    : null
}

const lineOf = (id: string, { productId, calculation, ...directions }: NewPrescriptionLine, basis = noBasis): Line => {
  const product = products.find((item) => item.id === productId)
  if (!product) throw new Error('no such product')
  return {
    id,
    productId,
    names: product.names,
    strength: product.strength,
    unit: product.stockUnit,
    dispensed: 0,
    ...directions,
    calculation: calculationOf(calculation, basis, product.stockUnit),
  }
}

/** Amoxicillin, one tablet twice a day for 7 days with food: 14 tablets from the clinic. */
export const amoxicillin = lineOf('019a3f00-0000-7000-8000-0000000009b1', {
  productId: products[0]?.id as string,
  dose: 1,
  route: 'oral',
  frequency: 'twice_a_day',
  days: 7,
  quantity: 14,
  note: 'yeməklə',
  suppliedByClinic: true,
})

export const prescriptionOf = (overrides: Partial<Prescription> = {}): Prescription => ({
  id: '019a3f00-0000-7000-8000-0000000009a1',
  visitId,
  status: 'draft',
  version: 1,
  prescriber: { id: me.id, displayName: 'Leyla Həsənova' },
  issuedAt: null,
  cancelledAt: null,
  cancelReason: null,
  lines: [amoxicillin],
  ...overrides,
})
export const issuedOf = () => prescriptionOf({ status: 'issued', version: 2, issuedAt: '2026-10-27T05:30:00.000Z' })

/** The visit's draft invoice before its first line. */
export const emptyInvoice: Invoice = {
  id: '019a3f00-0000-7000-8000-0000000001a1',
  status: 'draft',
  version: 1,
  number: null,
  issuedAt: null,
  visitId,
  patientId: visit.patient.id,
  clientId: visit.owner.id,
  currency: 'AZN',
  lines: [],
  totalMinor: 0,
  paidMinor: 0,
  remainderMinor: 0,
}

/**
 * A fake of the prescription routes, enough to answer the card as the API would: the draft created with its line,
 * lines added, changed and removed, the prescription issued and cancelled, each against the version in If-Match (412
 * when stale) and each answering the prescription as it then stands.
 */
export function stubPrescriptionApi(fetchMock: Mock<typeof fetch>, prescriptions: Prescription[] = [], who: Me = me) {
  const server = {
    prescriptions,
    /** An answer given in place of the next changes, while set. */
    refuse: undefined as (() => Answer) | undefined,
    /** The next changes are stored, and their answers lost on the way. */
    loseAnswers: false,
    basis: noBasis,
    lots: [] as UsableLots['lots'],
    invoice: null as Invoice | null,
    services: [] as Services['services'],
    cancelVisit: (): Answer => Response.json({ ...visit, status: 'discarded' }),
  }
  stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${visitPath}`]: () => Response.json(visit),
    [`GET ${visitPath}/observations`]: () => Response.json({ observations: [] }),
    [`GET ${practicePath}/patients/${visit.patient.id}/last-weight`]: () => Response.json({ lastWeight: null }),
    [`GET ${visitPath}/invoice`]: () => Response.json({ invoice: server.invoice }),
    [`GET ${practicePath}/services`]: () => Response.json({ services: server.services }),
    [`GET ${visitPath}/prescriptions`]: () => Response.json({ prescriptions: server.prescriptions }),
    [`GET ${practicePath}/products`]: () => Response.json({ products }),
    ...Object.fromEntries(
      products.map((product) => [
        `GET ${practicePath}/products/${product.id}/lots`,
        () => Response.json({ lots: server.lots }),
      ]),
    ),
    [`GET ${visitPath}/dose-basis`]: () => Response.json(server.basis),
    [`POST ${visitPath}/cancel`]: () => server.cancelVisit(),
  })
  const routed = fetchMock.getMockImplementation()
  if (!routed) throw new Error('stubApi answers through the mock implementation')
  const stored = (after: Prescription) => {
    if (server.loseAnswers) throw new TypeError('Failed to fetch')
    return Response.json(after)
  }
  /** A line already there: a retry when it is the same, refused when it is not. */
  const retried = (on: Prescription, lineId: string, line: NewPrescriptionLine) =>
    JSON.stringify(on.lines.find((item) => item.id === lineId)) === JSON.stringify(lineOf(lineId, line, server.basis))
      ? stored(on)
      : problemAnswer(409, 'The line id is already a line')
  /** A dose that comes out otherwise than the vet was shown is refused, as the API refuses it. */
  const moved = (line: Partial<NewPrescriptionLine>, unit: StockUnit) =>
    line.calculation !== undefined &&
    calculationOf(line.calculation, server.basis, unit)?.amount !== line.calculation.shown
  const unitOf = (productId: string) => products.find((item) => item.id === productId)?.stockUnit as StockUnit
  const doseMoved = () => problemAnswer(409, 'The dose comes out otherwise than it was shown')
  const dispenses = new Map<string, NewDispense>()
  /** A dispense, as the API makes one: the line's progress, the lot's stock, and the invoice's line. */
  const dispensed = (on: Prescription, lineId: string, id: string, asked: NewDispense) => {
    const line = on.lines.find((item) => item.id === lineId) as Line
    const lot = server.lots.find((item) => item.id === asked.lotId)
    const before = dispenses.get(id)
    if (before)
      return JSON.stringify(before) === JSON.stringify(asked)
        ? stored(on)
        : problemAnswer(409, "The dispense id is another dispense's")
    if (server.invoice?.status === 'issued')
      return problemAnswer(409, "The visit's invoice is issued", 'vetora.frozen_record')
    const refused = (rule: string) => problemAnswer(409, 'Refused by a rule of the record', rule)
    if (on.status !== 'issued') return refused('vetora.not_dispensable')
    if (line.dispensed + asked.quantity > line.quantity) return refused('vetora.more_than_prescribed')
    if (!lot) return refused('vetora.lot_not_usable')
    if (lot.onHand < asked.quantity) return refused('vetora.stock_below_zero')
    dispenses.set(id, asked)
    server.lots = server.lots
      .map((item) => (item === lot ? { ...lot, onHand: lot.onHand - asked.quantity } : item))
      .filter((item) => item.onHand > 0)
    const invoice = server.invoice ?? emptyInvoice
    const charge: Invoice['lines'][number] = {
      id,
      kind: 'dispense',
      serviceId: null,
      description: charged(line),
      quantity: asked.quantity,
      unit: line.unit,
      batch: { number: lot.number, expiryOn: lot.expiryOn },
      fixed: true,
      unitPriceMinor: 50,
      totalMinor: Math.round(asked.quantity * 50),
    }
    const totalMinor = invoice.totalMinor + charge.totalMinor
    server.invoice = {
      ...invoice,
      version: invoice.version + 1,
      lines: [...invoice.lines, charge],
      totalMinor,
      remainderMinor: totalMinor,
    }
    const after = {
      ...on,
      lines: on.lines.map((item) => (item === line ? { ...line, dispensed: line.dispensed + asked.quantity } : item)),
    }
    server.prescriptions = server.prescriptions.map((item) => (item === on ? after : item))
    return stored(after)
  }
  const asked: { path: string; ifMatch: string | null; body: unknown }[] = []
  fetchMock.mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(request.url).pathname
    const root = `${practicePath}/prescriptions/`
    if (!path.startsWith(root)) return routed(input, init)
    const text = await request.text()
    const body = text ? JSON.parse(text) : undefined
    const ifMatch = request.headers.get('if-match')
    asked.push({ path: path.slice(root.length).replace(/[0-9a-f-]{36}/g, '*'), ifMatch, body })
    if (server.refuse) {
      const refused = server.refuse()
      if (refused === 'offline') throw new TypeError('Failed to fetch')
      return refused
    }
    const [id, ...rest] = path.slice(root.length).split('/')
    const before = server.prescriptions.find((item) => item.id === id)
    if (!before) {
      const { id: lineId, ...line } = body.line
      if (moved(line, unitOf(line.productId))) return doseMoved()
      const created = prescriptionOf({ id, lines: [lineOf(lineId, line, server.basis)] })
      server.prescriptions = [...server.prescriptions, created]
      return stored(created)
    }
    if (rest[2] === 'dispenses') return dispensed(before, rest[1] as string, rest[3] as string, body)
    if (rest.length === 0) return retried(before, body.line.id, (({ id: _, ...line }) => line)(body.line))
    if (rest.length === 2 && before.lines.some((line) => line.id === rest[1]))
      return retried(before, rest[1] as string, body)
    if (ifMatch !== `"${before.version}"`) return problemAnswer(412, 'The prescription changed since it was read')
    const after = { ...before, version: before.version + 1 }
    const [part, lineId, verb] = rest
    const written = before.lines.find((line) => line.id === lineId)
    if (body?.calculation && moved(body, written?.unit ?? unitOf(body.productId))) return doseMoved()
    if (part === 'issue') Object.assign(after, { status: 'issued', issuedAt: '2026-10-27T05:30:00.000Z' })
    else if (part === 'cancel')
      Object.assign(after, {
        status: 'cancelled',
        cancelledAt: '2026-10-27T05:40:00.000Z',
        cancelReason: body.reason,
      })
    else if (verb === 'remove') after.lines = before.lines.filter((line) => line.id !== lineId)
    else if (verb === 'directions')
      after.lines = before.lines.map((line) => {
        if (line.id !== lineId) return line
        const { calculation, ...directions } = body
        // Not worked out again, a line keeps the calculation it has.
        const again = calculationOf(calculation, server.basis, line.unit)
        return { ...line, ...directions, calculation: again ?? line.calculation }
      })
    else after.lines = [...before.lines, lineOf(lineId as string, body, server.basis)]
    server.prescriptions = server.prescriptions.map((item) => (item.id === id ? after : item))
    return stored(after)
  })
  return { server, asked }
}

/** A medicine as the API writes it on an invoice: its names with its strength. */
const charged = ({ names, strength }: Prescription['lines'][number]) => {
  const named = (name: string | null) => (name && strength ? `${name} ${strength}` : name)
  return { az: named(names.az), ru: named(names.ru), en: named(names.en) }
}

/** A card, once it has loaded: the region its title names, holding the table (the loading card has none). */
export const card = (title: string) =>
  waitFor(() => {
    const region = screen.getByRole('region', { name: title })
    within(region).getByRole('table')
    return region
  })

/** The table's lines as a person reads them: medication, directions, quantity, supply. */
export const linesOf = (region: HTMLElement) =>
  within(region)
    .getAllByRole('row')
    .filter((row) => row.parentElement?.tagName === 'TBODY' && !row.classList.contains('vt-table-empty'))
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .slice(0, 4)
        .map((cell) => cell.textContent),
    )

/** Choose a medication in the card's search, which opens its form. */
export async function choose(user: UserEvent, region: HTMLElement, search: string, typed: string, name: string) {
  await user.type(within(region).getByRole('combobox', { name: search }), typed)
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }))
  return within(region).findByRole('form', { name })
}
