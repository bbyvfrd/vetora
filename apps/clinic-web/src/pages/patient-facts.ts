import type { PatientAlert, Visit } from '@vetora/contracts'
import { type PatientAlert as AlertBadge, formatAge, type PatientFact } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { nameIn } from '../names'

/** What a header says of a patient, in the same words and order on their page and on a visit. */

type Known = Pick<Visit['patient'], 'species' | 'breed' | 'sex' | 'isNeutered' | 'birthDate'>

/** Species, breed, sex and, as of the day `on`, age; as many as are known. */
export function patientFacts(t: TFunction, language: string, patient: Known, on: string): PatientFact[] {
  const { species, breed, sex, isNeutered, birthDate } = patient
  return [
    { label: t('patient.species'), value: nameIn(species, language) },
    ...(breed ? [{ label: t('patient.breed'), value: nameIn(breed, language) }] : []),
    {
      label: t('patient.sex'),
      value: `${t(`sex.${sex}`)}${isNeutered ? `, ${t(`visit.neutered.${sex}`)}` : ''}`,
      icon: sex === 'unknown' ? undefined : sex,
    },
    ...(birthDate ? [{ label: t('visit.age'), value: formatAge(birthDate, { on }) }] : []),
  ]
}

/** What can hurt the patient or the staff is danger; what only asks for care is a warning. */
const drawn = {
  allergy: { status: 'danger', icon: 'allergy' },
  behaviour: { status: 'warning' },
  contagious: { status: 'danger' },
  other: { status: 'warning' },
} as const satisfies Record<PatientAlert['kind'], Pick<AlertBadge, 'status' | 'icon'>>

/** An alert in words: "Allergy: penicillin". One of no named kind is its own text. */
export const alertText = (t: TFunction, { kind, text }: Pick<PatientAlert, 'kind' | 'text'>) =>
  kind === 'other' ? text : t('alert.worded', { kind: t(`alert.kind.${kind}`), text })

/** The alerts as a header shows them beside the name, one written twice shown once. */
export const alertBadges = (t: TFunction, alerts: PatientAlert[]): AlertBadge[] =>
  [...new Map(alerts.map((alert) => [alertText(t, alert), alert])).entries()].map(([label, { kind }]) => ({
    label,
    ...drawn[kind],
  }))
