import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import {
  CONSENT_PROCEDURE_MAX,
  CONSENT_SCOPES,
  ConsentRequest,
  can,
  type DocumentQuery,
  type IssuedDocument,
  type Me,
} from '@vetora/contracts'
import { languageNames } from '@vetora/i18n'
import { Banner, Button, Card, Dialog, EmptyState, formatDate, Select, Skeleton, TextArea, Timeline } from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { documentsQuery, linkToDocument } from '../api/documents'
import { openInTab } from '../open-in-tab'
import { wallClock } from '../time'
import { LoadProblem } from './load-problem'
import { PrintDocument } from './PrintDocument'
import { stacked } from './stacked'

type DocumentsCardProps = {
  me: Me
  of: DocumentQuery
  /** What can be printed from here. */
  actions?: ReactNode
}

/**
 * What was issued of an animal, a visit or a sale (#97, #98; spec #95, story 7), the newest first: each stays as it was
 * printed, and opens in a new tab.
 */
export function DocumentsCard({ me, of, actions }: DocumentsCardProps) {
  const { t } = useTranslation()
  const loaded = useQuery(documentsQuery(me, of))
  const [unopened, setUnopened] = useState(false)
  const documents = loaded.data?.documents
  const nameOf = ({ kind, invoiceNumber }: IssuedDocument) =>
    invoiceNumber ? t('invoice.numbered', { number: invoiceNumber }) : t(`document.kind.${kind}`)
  const open = async ({ id }: IssuedDocument) => {
    setUnopened(false)
    setUnopened(!(await openInTab(() => linkToDocument(me, id))))
  }
  return (
    <Card title={t('document.title')} actions={actions}>
      <div style={stacked} aria-busy={loaded.isPending || undefined}>
        {unopened ? (
          <Banner status="danger" title={t('error.file.open.title')}>
            {t('error.file.open.body')}
          </Banner>
        ) : null}
        {loaded.isError ? <LoadProblem onRetry={() => void loaded.refetch()} /> : null}
        {loaded.isPending ? <Skeleton variant="block" lines={2} /> : null}
        {documents?.length === 0 ? (
          <EmptyState size="sm" icon="description" title={t('empty.documents.title')} />
        ) : null}
        {documents && documents.length > 0 ? (
          <Timeline
            label={t('document.title')}
            items={documents.map((document) => ({
              id: document.id,
              title: nameOf(document),
              date: `${formatDate(wallClock(document.issuedAt, me.practice.timeZone))} · ${document.issuedBy.displayName}`,
              detail: languageNames[document.language],
              icon: 'picture_as_pdf',
              action: (
                <Button
                  variant="ghost"
                  size="sm"
                  icon="open_in_new"
                  aria-label={`${t('file.open')}: ${nameOf(document)}, ${languageNames[document.language]}`}
                  onClick={() => void open(document)}
                >
                  {t('file.open')}
                </Button>
              ),
            }))}
          />
        ) : null}
      </div>
    </Card>
  )
}

type ConsentFormProps = {
  me: Me
  patientId: string
  /** Null away from a visit. */
  visitId: string | null
}

/**
 * A consent form to sign (#98; spec #95, story 5): what it is for and what will be done, then the form as it will print.
 * Closing the form goes back to what was typed.
 */
export function ConsentFormButton({ me, patientId, visitId }: ConsentFormProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [step, setStep] = useState<'closed' | 'filling' | ConsentRequest>('closed')
  const { control, handleSubmit, reset } = useForm<ConsentRequest>({
    resolver: zodResolver(ConsentRequest),
    defaultValues: { scope: 'surgery', procedure: '' },
  })
  if (!can(me.practice.roles, 'issueDocuments')) return null
  const close = () => {
    setStep('closed')
    reset()
  }
  return (
    <>
      <Button variant="ghost" size="sm" icon="signature" onClick={() => setStep('filling')}>
        {t('document.kind.consent_form')}
      </Button>
      {step === 'filling' ? (
        <Dialog
          open
          title={t('document.consent.fill')}
          onClose={close}
          closeLabel={t('action.close')}
          footer={
            <>
              <Button onClick={close}>{t('action.cancel')}</Button>
              <Button variant="primary" type="submit" form={formId}>
                {t('document.consent.preview')}
              </Button>
            </>
          }
        >
          <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(setStep)}>
            <Controller
              control={control}
              name="scope"
              render={({ field }) => (
                <Select
                  label={t('document.consent.scopeTitle')}
                  required
                  {...field}
                  options={CONSENT_SCOPES.map((value) => ({ value, label: t(`document.consent.scope.${value}`) }))}
                />
              )}
            />
            <Controller
              control={control}
              name="procedure"
              render={({ field, fieldState }) => (
                <TextArea
                  label={t('document.consent.procedure')}
                  hint={t('document.consent.procedureHint')}
                  required
                  rows={3}
                  maxLength={CONSENT_PROCEDURE_MAX}
                  {...field}
                  error={fieldState.error && t('field.consentProcedure')}
                />
              )}
            />
          </form>
        </Dialog>
      ) : null}
      {typeof step === 'object' ? (
        <PrintDocument
          me={me}
          document={{ kind: 'consent_form', patientId, visitId, ...step }}
          onClose={() => setStep('filling')}
          onIssued={close}
        />
      ) : null}
    </>
  )
}
