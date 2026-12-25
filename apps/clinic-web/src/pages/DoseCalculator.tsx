import { useQuery } from '@tanstack/react-query'
import {
  calculateDose,
  type DoseCalculation,
  DosePerKg,
  doseRefusal,
  isAboveMax,
  isAmountAboveMax,
  isOldWeight,
  type Me,
  type MedicineRoute,
  offeredDose,
  type StockUnit,
  usualDoseFor,
} from '@vetora/contracts'
import { Banner, formatDate, parseNumber, TextField } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { doseBasisQuery } from '../api/prescriptions'
import { wallClock } from '../time'
import { amountIn, concentrationIn, kgIn, perKgIn, perKgUnit } from '../units'
import { LoadProblem } from './load-problem'
import { asTyped, typedNumber } from './typed-number'

/**
 * The dose calculator (#44; spec #41, "The dose calculator"; stories 14 to 25), inline in the form that writes a dose, on
 * a prescription's line (`PrescriptionLineForm.tsx`) and in the room (`GivenCard.tsx`, #47):
 * the dose per kg with, under it, how the dose is worked out, from the weight to the amount. It starts from the usual
 * dose for the species and the route, and the form takes what it offers until the person types a dose of their own. A
 * line already worked out shows the weight it was worked out from, and stays so until they change the dose per kg
 * or calculates again (PT-2). With no weight, no concentration or units that do not match, it says why and the dose is
 * typed; above the maximum it warns and never blocks (PT-3).
 */

/** What the working out is written as: "4.2 kg × 0.05 mg/kg ÷ 0.5 mg/ml = 0.42 ml". */
const workingOf = (t: TFunction, from: DoseCalculation, stockUnit: StockUnit) =>
  `${kgIn(t, from.weightKg)} × ${perKgIn(t, from)} ÷ ${concentrationIn(t, from.concentration, stockUnit)} = ${amountIn(t, from.amount, stockUnit)}`

/** The dose per kg as a form's field; blank, the dose is typed without the calculator. */
export const perKgField = z.union([
  z
    .string()
    .regex(/^\s*$/)
    .transform(() => null),
  typedNumber.pipe(DosePerKg.shape.perKg),
])

type UseDoseCalculator = {
  me: Me
  visitId: string
  product: { id: string; unit: StockUnit }
  route: MedicineRoute | undefined
  /** The dose per kg as typed. */
  typed: string
  /** The dose as typed, or as the calculator filled it in. */
  dose: string
  /** The calculation in force, of a line that has one. */
  stored: DoseCalculation | null
  /** A line being changed: nothing is worked out until the person asks. */
  changing: boolean
  /** What is written has a dose; left out, it does. */
  dosed?: boolean
}

export function useDoseCalculator({
  me,
  visitId,
  product,
  route,
  typed,
  dose,
  stored,
  changing,
  dosed = true,
}: UseDoseCalculator) {
  const basis = useQuery({ ...doseBasisQuery(me, visitId, product.id), enabled: dosed })
  const [asked, setAsked] = useState(!changing)
  // The unit of what is typed, kept with it: another route's usual dose may be in another one.
  const [unitTyped, setUnitTyped] = useState(stored?.unit)

  const { weight = null, concentration = null, doses = [] } = basis.data ?? {}
  const usual = usualDoseFor(doses, route)
  const unit = unitTyped ?? usual?.unit ?? concentration?.unit
  const refusal = basis.data && doseRefusal({ concentration, weightKg: weight?.kg ?? null }, unit)
  const perKg = DosePerKg.shape.perKg.safeParse(parseNumber(typed)).data
  const working: DosePerKg | undefined =
    asked && basis.data && !refusal && perKg !== undefined && unit ? { perKg, unit } : undefined
  const result =
    working && weight && concentration
      ? calculateDose({
          weightKg: weight.kg,
          dosePerKg: working.perKg,
          doseUnit: working.unit,
          concentration: concentration.amount,
          concentrationUnit: concentration.unit,
          stockUnit: product.unit,
        })
      : undefined
  const now: DoseCalculation | undefined =
    working && weight && concentration && result
      ? { ...working, weightKg: weight.kg, concentration, amount: result.amount }
      : undefined

  const amount = parseNumber(dose)
  const aboveMax =
    (working !== undefined && isAboveMax(working, usual)) ||
    (amount !== null &&
      weight !== null &&
      concentration !== null &&
      isAmountAboveMax(amount, { weightKg: weight.kg, concentration }, usual))

  return {
    basis,
    usual,
    unit,
    refusal,
    weight,
    working,
    /** The working out to show: this one, or the one the line keeps. */
    shown: now ?? (asked ? undefined : (stored ?? undefined)),
    fresh: now !== undefined,
    /** What a line saved now says of it. */
    calculation: working && result ? { ...working, shown: result.amount } : undefined,
    /** The dose the form takes, while the person types no other: null for none, undefined while nothing is asked. */
    offered: asked && basis.data ? (result?.offered ?? null) : undefined,
    /** The usual dose per kg to start from: null for none, undefined while the line keeps its own. */
    start: asked && basis.data && (!refusal || refusal === 'units') ? (usual ?? null) : undefined,
    /** The weight is worth taking again. */
    old: weight !== null && isOldWeight(weight.occurredAt, new Date()),
    /** The dose per kg, or the dose itself, is above the maximum for the species. */
    aboveMax,
    changedWeight: !asked && stored !== null && weight !== null && weight.kg !== stored.weightKg,
    ask: () => setAsked(true),
    /** The dose per kg was typed, or taken from the usual one, in this unit. */
    keepUnit: setUnitTyped,
  }
}

export type DoseCalculator = ReturnType<typeof useDoseCalculator>

type FilledDose = {
  /** The dose the form opened with. */
  opened: string
  read: (field: 'perKg' | 'dose') => string
  write: (field: 'perKg' | 'dose', value: string, options?: { shouldValidate: boolean }) => void
  /** The dose was filled in: what follows it follows. */
  onDose: () => void
}

/** Fills the usual dose per kg and the dose worked out into the form's fields, until the person types their own. */
export function useFilledDose({ start, offered, keepUnit }: DoseCalculator, form: FilledDose) {
  const started = useRef('')
  const fillPerKg = useEffectEvent(() => {
    const typed = form.read('perKg')
    if (start === undefined || (typed.trim() !== '' && typed !== started.current)) return
    started.current = asTyped(start?.usualPerKg)
    keepUnit(start?.unit)
    form.write('perKg', started.current)
  })
  const offeredBefore = useRef(form.opened)
  const fillDose = useEffectEvent(() => {
    const typed = form.read('dose')
    if (offered === undefined || (typed.trim() !== '' && typed !== offeredBefore.current)) return
    // With none to offer, the one offered before goes: it came from another dose per kg.
    offeredBefore.current = asTyped(offered)
    if (offeredBefore.current === typed) return
    form.write('dose', offeredBefore.current, { shouldValidate: offered !== null })
    form.onDose()
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: filled in again when what the calculator starts from changes
  useEffect(() => fillPerKg(), [start])
  // biome-ignore lint/correctness/useExhaustiveDependencies: filled in again when the dose worked out changes
  useEffect(() => fillDose(), [offered])
}

/** The calculator's notices, for the top of the form. */
export function DoseNotices({ calculator, timeZone }: { calculator: DoseCalculator; timeZone: string }) {
  const { t } = useTranslation()
  const { basis, refusal, weight, usual, old, aboveMax } = calculator
  if (basis.isError && !basis.data) {
    return <LoadProblem onRetry={() => void basis.refetch()} />
  }
  if (refusal) {
    return (
      <Banner status="info" title={t(`dose.off.${refusal}`)}>
        {t('dose.off.body')}
      </Banner>
    )
  }
  return (
    <>
      {calculator.changedWeight ? (
        <Banner
          status="info"
          title={t('dose.weightChanged')}
          action={{ label: t('dose.again'), onClick: calculator.ask }}
        >
          {weight ? weightText(t, weight, timeZone) : null}
        </Banner>
      ) : null}
      {calculator.fresh && old ? (
        <Banner status="warning" title={t('warning.weightOld.title')}>
          {t('warning.weightOld.body')}
        </Banner>
      ) : null}
      {aboveMax && usual?.maxPerKg ? (
        <Banner status="warning" title={t('warning.doseAboveMax.title')}>
          {t('warning.doseAboveMax.body', { max: perKgIn(t, { perKg: usual.maxPerKg, unit: usual.unit }) })}
        </Banner>
      ) : null}
    </>
  )
}

/** "Last weight: 4 kg, 12.10.2026". */
const weightText = (t: TFunction, weight: { kg: number; occurredAt: string }, timeZone: string) =>
  t('visit.lastWeight', { value: kgIn(t, weight.kg), date: formatDate(wallClock(weight.occurredAt, timeZone)) })

/**
 * Under a dose: what it was worked out from, when it was (RX-5). One typed over the dose worked out has the whole
 * working with its result, so that nobody takes it for the calculator's.
 */
export function Calculated({ of }: { of: { dose: number; unit: StockUnit; calculation: DoseCalculation | null } }) {
  const { t } = useTranslation()
  const { dose, unit, calculation } = of
  if (!calculation) return null
  const from = `${kgIn(t, calculation.weightKg)} × ${perKgIn(t, calculation)}`
  const asOffered = offeredDose(calculation.amount, unit) === dose
  return (
    <div className="caption">
      {t('dose.calculated', { working: asOffered ? from : workingOf(t, calculation, unit) })}
    </div>
  )
}

type DosePerKgFieldProps = {
  calculator: DoseCalculator
  stockUnit: StockUnit
  timeZone: string
  name: string
  value: string
  onChange: (typed: string) => void
  onBlur: () => void
  invalid: boolean
}

/** The dose per kg, and under it how the dose is worked out; left out while no dose can be. */
export function DosePerKgField({ calculator, stockUnit, timeZone, onChange, invalid, ...field }: DosePerKgFieldProps) {
  const { t } = useTranslation()
  const { basis, refusal, weight, usual, shown, fresh, unit, old } = calculator
  if (refusal || (basis.isError && !basis.data)) return null
  const hint = [
    fresh && weight && (old || !weight.onThisVisit) ? weightText(t, weight, timeZone) : null,
    shown && workingOf(t, shown, stockUnit),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <TextField
      label={t('dose.perKg')}
      inputMode="decimal"
      autoComplete="off"
      disabled={!basis.data}
      suffix={unit && perKgUnit(t, unit)}
      {...field}
      onChange={(event) => {
        // What is typed is in the unit shown beside it, and asks for the dose to be worked out. An emptied field
        // starts again, in the unit of the route's usual dose.
        calculator.keepUnit(event.target.value.trim() === '' ? usual?.unit : unit)
        calculator.ask()
        onChange(event.target.value)
      }}
      hint={hint || undefined}
      error={invalid ? t('field.dosePerKg') : undefined}
    />
  )
}
