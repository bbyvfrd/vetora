import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import {
  type Administration,
  calculateDose,
  type DoseBasis,
  type Invoice,
  type Me,
  type NewAdministration,
  type NewDispense,
  type NewDoseCalculation,
  type NewPrescriptionLine,
  type PatientPreventive,
  type Prescription,
  type Products,
  type Services,
  type StockUnit,
  type UsableLots,
  type Visit,
} from '@vetora/contracts'
import type { Mock } from 'vitest'
import { i18next } from '../i18n'
import { type Answer, meOf, problemAnswer, stubApi } from '../test-support'

/**
 * What the page tests of the Prescription card (#43, #44, #45) and of the Given in the room card (#46) share: a visit,
 * its products, a fake of their routes, and how a person finds a card and opens its form.
 */

/** What stands between a number and its noun or unit (formats.md, Units). */
export const NBSP = '\u00a0'
/** What there is to press on a card beside Print, which everyone who reads it has. */
export const pressable = (region: HTMLElement) =>
  within(region)
    .queryAllByRole('button')
    .filter((button) => !button.getAttribute('aria-label')?.startsWith(`${i18next.t('action.print')}: `))
export const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
export const visitId = '019a3f00-0000-7000-8000-0000000000f1'
export const visitPath = `${practicePath}/visits/${visitId}`

/** A draft visit of Şəkər, started by Leyla at 09:05 in Baku. */
export const visit: Visit = {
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
    alerts: [],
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
  diagnoses: [],
  amendments: [],
}

/** A tablet, an eye drop sold in bottles of 5 ml, gauze, which nobody prescribes, an ampoule, food, only sold, and a controlled drug. */
export const products: Products['products'] = [
  {
    id: '019a3f00-0000-7000-8000-0000000007a1',
    names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
    kind: 'drug',
    stockUnit: 'tablet',
    packSize: null,
    strength: '250 mg',
    isControlled: false,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a2',
    names: { az: 'Göz damcısı', ru: 'Глазные капли', en: 'Eye drops' },
    kind: 'drug',
    stockUnit: 'ml',
    packSize: 5,
    strength: null,
    isControlled: false,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a3',
    names: { az: 'Tənzif', ru: 'Марля', en: 'Gauze' },
    kind: 'consumable',
    stockUnit: 'piece',
    packSize: null,
    strength: null,
    isControlled: false,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a4',
    names: { az: 'Maropitant', ru: 'Маропитант', en: 'Maropitant' },
    kind: 'drug',
    stockUnit: 'ampoule',
    packSize: null,
    strength: '10 mg/ml',
    isControlled: false,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a5',
    names: { az: 'Quru yem', ru: 'Сухой корм', en: 'Dry food' },
    kind: 'retail',
    stockUnit: 'piece',
    packSize: null,
    strength: null,
    isControlled: false,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a6',
    names: { az: 'Ketamin', ru: 'Кетамин', en: 'Ketamine' },
    kind: 'drug',
    stockUnit: 'ampoule',
    packSize: null,
    strength: '50 mg/ml',
    isControlled: true,
  },
]

/** What a cat is given on a schedule: rabies yearly, worms every three months. */
export const catProtocols: PatientPreventive['protocols'] = [
  {
    id: '019a3f00-0000-7000-8000-000000000d01',
    kind: 'vaccine',
    name: { az: 'Quduzluq', ru: 'Бешенство', en: 'Rabies' },
    interval: { days: 365, young: null },
    productIds: [],
  },
  {
    id: '019a3f00-0000-7000-8000-000000000d02',
    kind: 'deworming',
    name: { az: 'Dehelmintizasiya', ru: 'Дегельминтизация', en: 'Deworming' },
    interval: { days: 90, young: { untilWeeks: 26, days: 30 } },
    productIds: [],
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
    isControlled: product.isControlled,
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
export const issuedOf = (overrides: Partial<Prescription> = {}) =>
  prescriptionOf({ status: 'issued', version: 2, issuedAt: '2026-10-27T05:30:00.000Z', ...overrides })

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
  subtotalMinor: 0,
  discount: null,
  totalMinor: 0,
  paidMinor: 0,
  remainderMinor: 0,
  replaces: null,
}

/**
 * A fake of the prescription routes and of Give, enough to answer the cards as the API would: the draft created with its line,
 * lines added, changed and removed, the prescription issued and cancelled, each against the version in If-Match (412
 * when stale) and each answering the prescription as it then stands.
 */
export function stubPrescriptionApi(fetchMock: Mock<typeof fetch>, prescriptions: Prescription[] = [], who: Me = me) {
  const server = {
    prescriptions,
    administrations: [] as Administration[],
    /** An answer given in place of the next changes, while set. */
    refuse: undefined as (() => Answer) | undefined,
    /** The next changes are stored, and their answers lost on the way. */
    loseAnswers: false,
    /** Changes are answered once it resolves. */
    hold: undefined as Promise<void> | undefined,
    /** The invoice cannot be read, while set. */
    loseInvoice: false,
    /** The visit was cancelled elsewhere. */
    visitGone: false,
    basis: noBasis,
    lots: [] as UsableLots['lots'],
    preventive: { records: [], due: [], protocols: catProtocols } as PatientPreventive,
    invoice: null as Invoice | null,
    services: [] as Services['services'],
    cancelVisit: (): Answer => Response.json({ ...visit, status: 'discarded' }),
  }
  stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${visitPath}`]: () => (server.visitGone ? problemAnswer(404, 'No such visit') : Response.json(visit)),
    [`GET ${visitPath}/observations`]: () => Response.json({ observations: [] }),
    [`GET ${practicePath}/patients/${visit.patient.id}/files`]: () => Response.json({ files: [] }),
    [`GET ${practicePath}/documents`]: () => Response.json({ documents: [] }),
    [`GET ${practicePath}/patients/${visit.patient.id}/preventive`]: () => Response.json(server.preventive),
    [`GET ${practicePath}/patients/${visit.patient.id}/last-weight`]: () => Response.json({ lastWeight: null }),
    [`GET ${visitPath}/invoice`]: () => (server.loseInvoice ? 'offline' : Response.json({ invoice: server.invoice })),
    [`GET ${practicePath}/services`]: () => Response.json({ services: server.services }),
    [`GET ${visitPath}/prescriptions`]: () => Response.json({ prescriptions: server.prescriptions }),
    [`GET ${visitPath}/administrations`]: () => Response.json({ administrations: server.administrations }),
    [`GET ${visitPath}/recheck`]: () => Response.json({ recheck: null }),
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
  const answered = (body: unknown) => {
    if (server.loseAnswers) throw new TypeError('Failed to fetch')
    return Response.json(body)
  }
  const stored = (after: Prescription) => answered(after)
  /** A line already there: a retry when it is the same, refused when it is not. */
  const retried = (on: Prescription, lineId: string, line: NewPrescriptionLine) =>
    JSON.stringify(on.lines.find((item) => item.id === lineId)) === JSON.stringify(lineOf(lineId, line, server.basis))
      ? stored(on)
      : problemAnswer(409, 'The line id is already a line')
  /** A dose that comes out otherwise than the person was shown is refused, as the API refuses it. */
  const moved = (line: { calculation?: NewDoseCalculation }, unit: StockUnit) =>
    line.calculation !== undefined &&
    calculationOf(line.calculation, server.basis, unit)?.amount !== line.calculation.shown
  const unitOf = (productId: string) => products.find((item) => item.id === productId)?.stockUnit as StockUnit
  const doseMoved = () => problemAnswer(409, 'The dose comes out otherwise than it was shown')
  const refused = (rule: string) => problemAnswer(409, 'Refused by a rule of the record', rule)
  /** What a medicine taken from a lot does, as the API does it: the lot's stock and the invoice's line, or the rule that refuses. */
  const takeAndCharge = (
    id: string,
    kind: 'dispense' | 'administration',
    product: Pick<Line, 'names' | 'strength' | 'unit'>,
    { lotId, quantity }: { lotId: string; quantity: number },
  ) => {
    const lot = server.lots.find((item) => item.id === lotId)
    if (!lot) return refused('vetora.lot_not_usable')
    if (lot.onHand < quantity) return refused('vetora.stock_below_zero')
    server.lots = server.lots
      .map((item) => (item === lot ? { ...lot, onHand: lot.onHand - quantity } : item))
      .filter((item) => item.onHand > 0)
    const invoice = server.invoice ?? emptyInvoice
    const batch = { number: lot.number, expiryOn: lot.expiryOn }
    const charge: Invoice['lines'][number] = {
      id,
      kind,
      serviceId: null,
      description: charged(product),
      quantity,
      unit: product.unit,
      productId: null,
      batches: [batch],
      available: null,
      actId: id,
      unitPriceMinor: 50,
      grossMinor: Math.round(quantity * 50),
      discount: null,
      totalMinor: Math.round(quantity * 50),
    }
    const totalMinor = invoice.totalMinor + charge.totalMinor
    server.invoice = {
      ...invoice,
      version: invoice.version + 1,
      lines: [...invoice.lines, charge],
      subtotalMinor: totalMinor,
      discount: null,
      totalMinor,
      remainderMinor: totalMinor,
    }
    return batch
  }
  const dispenses = new Map<string, NewDispense>()
  /** A dispense, as the API makes one: the line's progress, the lot's stock, and the invoice's line. */
  const dispensed = (on: Prescription, lineId: string, id: string, asked: NewDispense) => {
    const line = on.lines.find((item) => item.id === lineId) as Line
    const before = dispenses.get(id)
    if (before)
      return JSON.stringify(before) === JSON.stringify(asked)
        ? stored(on)
        : problemAnswer(409, "The dispense id is another dispense's")
    if (server.invoice?.status === 'issued')
      return problemAnswer(409, "The visit's invoice is issued", 'vetora.frozen_record')
    if (on.status !== 'issued') return refused('vetora.not_dispensable')
    if (line.dispensed + asked.quantity > line.quantity) return refused('vetora.more_than_prescribed')
    const taken = takeAndCharge(id, 'dispense', line, asked)
    if (taken instanceof Response) return taken
    dispenses.set(id, asked)
    const after = {
      ...on,
      lines: on.lines.map((item) => (item === line ? { ...line, dispensed: line.dispensed + asked.quantity } : item)),
    }
    server.prescriptions = server.prescriptions.map((item) => (item === on ? after : item))
    return stored(after)
  }
  /** What a product was given under, which proposes it the next time. */
  const scheduled = (productId: string, asked: NewAdministration['schedule']): Administration['schedule'] => {
    if (!asked) return null
    const protocols = server.preventive.protocols.map((item) => ({
      ...item,
      productIds: item.id === asked.protocolId ? [productId] : [],
    }))
    server.preventive = { ...server.preventive, protocols }
    const { id, kind, name } = protocols.find((item) => item.id === asked.protocolId) as (typeof protocols)[number]
    return { protocol: { id, kind, name }, nextDueOn: asked.nextDueOn }
  }
  const administered = new Map<string, NewAdministration>()
  /** Something given, as the API records it: the visit's list, the lot's stock, and the invoice's line. */
  const given = (id: string, asked: NewAdministration) => {
    const before = administered.get(id)
    if (server.visitGone) return problemAnswer(404, 'No such visit')
    if (before && JSON.stringify(before) !== JSON.stringify(asked))
      return problemAnswer(409, 'The id is of something else given')
    if (!before) {
      if (server.invoice?.status === 'issued') return refused('vetora.frozen_record')
      const product = products.find((item) => item.id === asked.productId)
      if (!product) throw new Error('no such product')
      const { names, strength, stockUnit: unit } = product
      if (moved(asked.given ?? {}, unit)) return doseMoved()
      const batch = takeAndCharge(id, 'administration', { names, strength, unit }, asked)
      if (batch instanceof Response) return batch
      administered.set(id, asked)
      const item: Administration = {
        id,
        productId: product.id,
        names,
        strength,
        unit,
        given: asked.given && {
          ...asked.given,
          calculation: calculationOf(asked.given.calculation, server.basis, unit),
        },
        quantity: asked.quantity,
        batch,
        schedule: scheduled(product.id, asked.schedule),
        givenBy: { id: who.id, displayName: 'Leyla Həsənova' },
        givenAt: '2026-10-27T05:20:00.000Z',
      }
      server.administrations = [...server.administrations, item]
    }
    return answered({ administrations: server.administrations })
  }
  const asked: { path: string; ifMatch: string | null; body: unknown }[] = []
  fetchMock.mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(request.url).pathname
    const root = [`${practicePath}/prescriptions/`, `${visitPath}/administrations/`].find((item) =>
      path.startsWith(item),
    )
    if (!root) return routed(input, init)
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
    await server.hold
    if (root.endsWith('/administrations/')) return given(id as string, body)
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
const charged = ({ names, strength }: Pick<Line, 'names' | 'strength'>) => {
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
