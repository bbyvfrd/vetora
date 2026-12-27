import type { InvoiceContents } from '@vetora/contracts'
import {
  DetailList,
  formatMinorUnits,
  formatNumber,
  type InvoiceLine,
  InvoiceTable,
  type InvoiceTotal,
  PrintSection,
  plural,
  SignatureBlock,
  Table,
} from '@vetora/ui'
import type { ReactNode } from 'react'
import {
  ClientPart,
  dateIn,
  Head,
  Medicines,
  Parties,
  PatientPart,
  type Say,
  type SheetProps,
  VetSigns,
  weightItem,
} from './parts.js'
import { NBSP, nameIn, unitWords } from './words.js'

/**
 * The five documents, each in the order of its parts the design system gives it (docs/design.md, "Print"). What they
 * say comes whole from the contents: a part with nothing in it is left out.
 */

/** Medication for the owner to buy and give. The controlled ones need the state's own form besides. */
export function PrescriptionSheet({ contents, ...say }: SheetProps<'prescription'>) {
  const { t, language } = say
  const { client, patient, weightKg, medicines, veterinarian, issuedOn } = contents
  return (
    <>
      <Head
        {...say}
        contents={contents}
        facts={[{ label: t('document.issuedOn'), value: issuedOn && dateIn(issuedOn, language) }]}
      />
      <Parties>
        <PatientPart {...say} patient={patient} extra={[weightItem(say, weightKg)]} />
        <ClientPart {...say} client={client} title={t('visit.owner')} />
      </Parties>
      <PrintSection breakable>
        <Medicines {...say} medicines={medicines} caption={t('document.kind.prescription')} toSupply />
      </PrintSection>
      {medicines.some((medicine) => medicine.isControlled) ? (
        <PrintSection>{t('document.stateForm')}</PrintSection>
      ) : null}
      <VetSigns {...say} name={veterinarian} />
    </>
  )
}

/** A part of the summary, when it says something. */
const Said = ({ title, children }: { title: string; children: string }) =>
  children.trim() ? (
    <PrintSection title={title} breakable>
      {children}
    </PrintSection>
  ) : null

/** What the owner takes home: what was found, what was done, what to do now. */
export function DischargeSheet({ contents, ...say }: SheetProps<'discharge_summary'>) {
  const { t, language } = say
  const { client, patient, weightKg, temperatureC, diagnoses, medicines, nextVisit, veterinarian } = contents
  const listed = diagnoses.map(({ text, kind }) =>
    kind === 'working' ? `${text} (${t('diagnosis.kind.working').toLocaleLowerCase(language)})` : text,
  )
  return (
    <>
      <Head
        {...say}
        contents={contents}
        facts={[
          { label: t('document.visitOn'), value: dateIn(contents.visitOn, language) },
          { label: t('role.veterinarian'), value: veterinarian },
        ]}
      />
      <Parties>
        <PatientPart
          {...say}
          patient={patient}
          extra={[
            weightItem(say, weightKg),
            temperatureC === null
              ? null
              : {
                  label: t('visit.vital.temperature'),
                  value: `${formatNumber(temperatureC, { decimals: 1, locale: language })}${NBSP}${t('unit.celsius')}`,
                },
          ]}
        />
        <ClientPart {...say} client={client} title={t('visit.owner')} />
      </Parties>
      <Said title={t('visit.section.diagnosis')}>{[...listed, contents.diagnosis].filter(Boolean).join('\n')}</Said>
      <Said title={t('visit.section.treatment')}>{contents.treatment}</Said>
      {medicines.length > 0 ? (
        <PrintSection title={t('document.treatmentPlan')} breakable>
          <Medicines {...say} medicines={medicines} caption={t('document.treatmentPlan')} />
        </PrintSection>
      ) : null}
      <Said title={t('visit.section.recommendations')}>{contents.recommendations}</Said>
      {nextVisit ? (
        <PrintSection title={t('document.nextVisit')}>
          {[
            [dateIn(nextVisit.on, language), nextVisit.at].filter(Boolean).join(', '),
            nextVisit.type && nameIn(nextVisit.type, language),
            nextVisit.reason,
          ]
            .filter(Boolean)
            .join('. ')}
        </PrintSection>
      ) : null}
      <VetSigns {...say} name={veterinarian} />
    </>
  )
}

/** What a discount takes off, in per cent when it was given so; why it was given is the clinic's. */
const discountText = (
  { t, language }: Say,
  { percent, amountMinor }: NonNullable<InvoiceContents['discount']>,
  currency: string,
) =>
  t('document.discount', {
    amount:
      percent === null
        ? formatMinorUnits(amountMinor, currency, language)
        : `${formatNumber(percent, { locale: language })}%`,
  })

/** Under the lines of an invoice with a discount of its own, each line stands at what it comes to before it. */
const linesOf = (say: Say, { lines, discount, currency }: InvoiceContents): InvoiceLine[] => {
  const { t, language } = say
  return lines.map((line) => {
    const word = line.unit && unitWords[line.unit]
    return {
      id: line.id,
      name: nameIn(line.description, language),
      quantity: line.quantity,
      unit: !word
        ? undefined
        : 'noun' in word
          ? plural(line.quantity, t(word.noun, { returnObjects: true }), language)
          : t(word.symbol),
      detail:
        [
          line.batchNumber && t('batch.numbered', { number: line.batchNumber }),
          line.discount && discountText(say, line.discount, currency),
        ]
          .filter(Boolean)
          .join(' · ') || undefined,
      price: line.unitPriceMinor,
      amount: discount ? line.grossMinor : line.totalMinor,
    }
  })
}

/** Paid in full, the invoice ends at what was paid. */
const totalsOf = (say: Say, contents: InvoiceContents): InvoiceTotal[] => {
  const { t } = say
  const { discount, subtotalMinor, totalMinor, paidMinor, remainderMinor, isDraft, currency } = contents
  return [
    ...(discount
      ? [
          { id: 'subtotal', label: t('invoice.subtotal'), amount: subtotalMinor },
          { id: 'discount', label: discountText(say, discount, currency), amount: -discount.amountMinor },
        ]
      : []),
    { id: 'total', label: t('invoice.total'), amount: totalMinor, strong: true },
    ...(paidMinor > 0 ? [{ id: 'paid', label: t('invoice.paid'), amount: paidMinor }] : []),
    ...(!isDraft && remainderMinor > 0
      ? [{ id: 'balance', label: t('invoice.balanceDue'), amount: remainderMinor, strong: true }]
      : []),
  ]
}

/** What the client owes, and what they paid. */
export function InvoiceSheet({ contents, ...say }: SheetProps<'invoice'>) {
  const { t, language } = say
  const { client, patient, veterinarian, number, issuedOn } = contents
  return (
    <>
      <Head
        {...say}
        contents={contents}
        number={number}
        facts={[{ label: t('document.issuedOn'), value: issuedOn && dateIn(issuedOn, language) }]}
      />
      {client || patient ? (
        <Parties>
          <ClientPart {...say} client={client} title={t('client.title')} />
          {patient ? (
            <PatientPart {...say} patient={patient} extra={[{ label: t('role.veterinarian'), value: veterinarian }]} />
          ) : null}
        </Parties>
      ) : null}
      <PrintSection breakable>
        <InvoiceTable
          caption={t('document.kind.invoice')}
          lines={linesOf(say, contents)}
          totals={totalsOf(say, contents)}
          currency={contents.currency}
          locale={language}
          labels={{
            item: t('invoice.column.item'),
            quantity: t('invoice.column.quantity'),
            price: t('invoice.column.price'),
            amount: t('invoice.column.amount'),
          }}
        />
      </PrintSection>
      <SignatureBlock
        signatures={[{ label: t('role.receptionist') }, { label: t('client.title') }]}
        signatureLabel={t('document.signature')}
      />
    </>
  )
}

type Vaccination = SheetProps<'vaccination_certificate'>['contents']['vaccinations'][number]

/** The clinic's record of an animal's vaccinations, for whoever asks for one: another clinic, a groomer, a kennel. */
export function CertificateSheet({ contents, ...say }: SheetProps<'vaccination_certificate'>) {
  const { t, language } = say
  const date = (day: string | null) => (day ? dateIn(day, language) : '')
  return (
    <>
      <Head {...say} contents={contents} facts={[{ label: t('document.issuedOn'), value: date(contents.issuedOn) }]} />
      <Parties>
        <PatientPart {...say} patient={contents.patient} inFull />
        <ClientPart {...say} client={contents.client} title={t('visit.owner')} />
      </Parties>
      <PrintSection title={t('patient.vaccinations')} breakable>
        <Table<Vaccination>
          caption={t('patient.vaccinations')}
          rows={contents.vaccinations}
          rowKey={(row) => row.id}
          columns={[
            { key: 'givenOn', header: t('register.date'), width: '14%', render: (row) => date(row.givenOn) },
            {
              key: 'vaccine',
              header: t('document.vaccine'),
              render: ({ protocol, product }) => (
                <>
                  {nameIn(protocol, language)}
                  {product ? <div className="caption">{nameIn(product, language)}</div> : null}
                </>
              ),
            },
            { key: 'batchNumber', header: t('batch.label'), width: '14%' },
            { key: 'nextDueOn', header: t('document.validUntil'), width: '16%', render: (row) => date(row.nextDueOn) },
            {
              key: 'veterinarian',
              header: t('role.veterinarian'),
              width: '22%',
              render: (row) => row.veterinarian ?? t('preventive.elsewhere'),
            },
          ]}
        />
      </PrintSection>
      <PrintSection>{t('document.notPassport')}</PrintSection>
      <VetSigns {...say} name={contents.veterinarian} />
    </>
  )
}

/** What the owner agrees to before it is done, to be signed on paper; its scan is attached to the patient (#87). */
export function ConsentSheet({ contents, ...say }: SheetProps<'consent_form'>) {
  const { t, language } = say
  const { scope, procedure, client, patient } = contents
  const statement: ReactNode[] = [t(`document.consent.statement.${scope}`), t('document.consent.owner')]
    .flatMap((text) => text.split('\n'))
    .map((text) => <li key={text}>{text}</li>)
  return (
    <>
      <Head
        {...say}
        contents={contents}
        facts={[{ label: t('document.issuedOn'), value: dateIn(contents.issuedOn, language) }]}
      />
      <Parties>
        <PatientPart {...say} patient={patient} inFull />
        <ClientPart {...say} client={client} title={t('visit.owner')} />
      </Parties>
      <PrintSection>
        <DetailList
          items={[
            { label: t('document.consent.scopeTitle'), value: t(`document.consent.scope.${scope}`) },
            { label: t('document.consent.procedure'), value: <span className="vt-psec-text">{procedure}</span> },
          ]}
        />
      </PrintSection>
      <PrintSection title={t('document.consent.statementTitle')}>
        <ul className="vt-psec-list">{statement}</ul>
      </PrintSection>
      <VetSigns
        {...say}
        name={contents.veterinarian}
        before={[{ label: t('document.consent.signedBy'), hint: t('document.consent.signature') }]}
      />
    </>
  )
}
