import { SUBSTANCE_UNITS, SubstanceUnit } from '@vetora/contracts'
import type { TFunction } from 'i18next'
import { z } from 'zod'
import { substanceUnitIn } from '../units'

/** What an active substance is measured in, as a select has it: blank is none chosen. */
export const typedUnit = z
  .literal('')
  .transform(() => null)
  .or(SubstanceUnit)

export const substanceUnits = (t: TFunction) =>
  SUBSTANCE_UNITS.map((unit) => ({ value: unit, label: substanceUnitIn(t, unit) }))
