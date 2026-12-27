import type { DocumentContents, DocumentMedicine } from '@vetora/contracts'
import type { Language } from '@vetora/i18n'
import {
  type DetailItem,
  DetailList,
  formatCount,
  formatDate,
  formatPhone,
  Letterhead,
  type PrintFact,
  PrintSection,
  type Signature,
  SignatureBlock,
  Table,
} from '@vetora/ui'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { amountIn, fullName, nameIn, nameOf, weightIn } from './words.js'

/** The parts the documents share (docs/design.md, "Print"): whose they are, whom they are about, who signs. */

/** The words of the document's language, and the language its numbers and dates are written in. */
export type Say = { t: TFunction; language: Language }

/** The clinic's logo, for the letterhead. */
export type Logoed = Say & { logo: string | null }

/** What each document is given. */
export type SheetProps<K extends DocumentContents['kind']> = Logoed & {
  contents: Extract<DocumentContents, { kind: K }>
}

type Client = NonNullable<DocumentContents['client']>
type Patient = NonNullable<DocumentContents['patient']>

export const dateIn = (day: string, language: Language) => formatDate(day, { locale: language })

type HeadProps = Logoed & {
  contents: DocumentContents
  number?: string | null
  /** The facts under the title; one with no value yet is left out. */
  facts: { label: string; value: string | null }[]
}

/** The clinic, what the document is, and its dates. */
export function Head({ t, logo, contents: { clinic, kind }, number, facts }: HeadProps) {
  return (
    <Letterhead
      logo={logo ?? undefined}
      clinic={clinic.name}
      details={[
        clinic.address,
        clinic.phone && formatPhone(clinic.phone),
        clinic.taxId && t('document.taxId', { number: clinic.taxId }),
      ].filter(Boolean)}
      title={t(`document.kind.${kind}`)}
      number={number ? t('document.number', { number }) : undefined}
      meta={facts.filter((fact): fact is PrintFact & { value: string } => fact.value !== null)}
    />
  )
}

/** Labelled facts, those that are known. */
const Known = ({ items }: { items: (DetailItem | null | false)[] }) => (
  <DetailList items={items.filter((item): item is DetailItem => !!item && !!item.value)} />
)

/** Who the client is; nothing for a sale to somebody nobody named. */
export function ClientPart({ t, client, title }: Say & { client: Client | null; title: string }) {
  if (!client) return null
  return (
    <PrintSection title={title}>
      <Known
        items={[
          { label: t('document.person'), value: fullName(client) },
          { label: t('client.phone'), value: client.phone && formatPhone(client.phone) },
          { label: t('document.address'), value: client.address },
        ]}
      />
    </PrintSection>
  )
}

const inThrees = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')

/** Nothing when nobody knows it: a form with "Unknown" on it reads as a mistake. */
const sexOf = ({ t }: Say, { sex, isNeutered }: Patient) =>
  sex === 'unknown' ? '' : [t(`sex.${sex}`), isNeutered ? t(`visit.neutered.${sex}`) : ''].filter(Boolean).join(', ')

/** Who the patient is: enough to tell them apart, or in full where the document identifies them. */
export function PatientPart({
  t,
  language,
  patient,
  inFull = false,
  extra = [],
}: Say & { patient: Patient; inFull?: boolean; extra?: (DetailItem | null)[] }) {
  const born = patient.birthDate && dateIn(patient.birthDate, language)
  return (
    <PrintSection title={t('patient.title')}>
      <Known
        items={[
          { label: t('patient.name'), value: patient.name },
          { label: t('patient.species'), value: nameIn(patient.species, language) },
          { label: t('patient.breed'), value: patient.breed && nameIn(patient.breed, language) },
          { label: t('patient.sex'), value: sexOf({ t, language }, patient) },
          inFull && {
            label: t('patient.birthDate'),
            value: born && (patient.birthDateIsEstimate ? t('patient.about', { date: born }) : born),
          },
          inFull && { label: t('patient.colour'), value: patient.colour },
          inFull && {
            label: t('patient.microchipNumber'),
            value: patient.microchipNumber && inThrees(patient.microchipNumber),
          },
          ...extra,
        ]}
      />
    </PrintSection>
  )
}

/** The weight a pharmacy checks a dose against. */
export const weightItem = ({ t, language }: Say, kg: number | null): DetailItem | null =>
  kg === null ? null : { label: t('visit.vital.weight'), value: weightIn(t, kg, language) }

/** The client and the patient side by side. */
export const Parties = ({ children }: { children: ReactNode }) => <PrintSection columns={2}>{children}</PrintSection>

/** How a medicine is given, as the client reads it: "1 tablet. Twice a day, by mouth, 7 days. With food". */
export function directionsOf({ t, language }: Say, medicine: DocumentMedicine): string {
  const { dose, unit, route, frequency, days, note } = medicine
  const lower = (text: string) => text.charAt(0).toLocaleLowerCase(language) + text.slice(1)
  const how = [
    frequency && t(`frequency.${frequency}`),
    route && t(`route.${route}`),
    days === null ? null : formatCount(days, t('count.day', { returnObjects: true }), language),
  ]
    .filter((part): part is string => !!part)
    .map((part, index) => (index === 0 ? part : lower(part)))
    .join(', ')
  return [dose === null ? null : amountIn(t, dose, unit, language), how, note].filter(Boolean).join('. ')
}

/** The medicines and how each is given; on a prescription with how much of it, and what the clinic hands over itself. */
export function Medicines({
  t,
  language,
  medicines,
  caption,
  toSupply,
}: Say & { medicines: DocumentMedicine[]; caption: string; toSupply?: boolean }) {
  return (
    <Table
      caption={caption}
      density="compact"
      rows={medicines}
      rowKey={(medicine) => medicine.id}
      columns={[
        {
          key: 'medication',
          header: t('prescription.medication'),
          width: '38%',
          render: (medicine) => (
            <>
              {nameOf(medicine, language)}
              {toSupply && medicine.suppliedByClinic ? (
                <div className="caption">{t('prescription.suppliedBy.clinic')}</div>
              ) : null}
            </>
          ),
        },
        ...(toSupply
          ? [
              {
                key: 'quantity',
                header: t('prescription.quantity'),
                width: '20%',
                render: (medicine: DocumentMedicine) => amountIn(t, medicine.quantity, medicine.unit, language),
              },
            ]
          : []),
        {
          key: 'directions',
          header: t('prescription.directions'),
          render: (medicine) => directionsOf({ t, language }, medicine),
        },
      ]}
    />
  )
}

/** Where the vet signs, by name when it is known who, and where the clinic stamps. */
export const VetSigns = ({ t, name, before = [] }: Say & { name: string | null; before?: Signature[] }) => (
  <SignatureBlock
    signatures={[...before, { label: t('role.veterinarian'), name: name ?? undefined }]}
    signatureLabel={t('document.signature')}
    stamp={t('document.stamp')}
  />
)
