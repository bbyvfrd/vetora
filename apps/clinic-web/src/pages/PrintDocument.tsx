import { useQuery, useQueryClient } from '@tanstack/react-query'
import { can, type DocumentRequest, type Me } from '@vetora/contracts'
import { DocumentSheet, documentTitle } from '@vetora/documents'
import { type Language, languageNames, languages } from '@vetora/i18n'
import { Banner, Button, type ButtonProps, PrintPreview, Skeleton, toast } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { documentPreviewQuery, documentsKey, issueDocument, linkToDocument } from '../api/documents'
import { openInTab } from '../open-in-tab'
import { LoadProblem } from './load-problem'

type PrintDocumentProps = {
  me: Me
  document: DocumentRequest
  onClose: () => void
  /** Told in place of `onClose` once the document is issued and its PDF open. */
  onIssued?: () => void
}

type Failure = 'changed' | 'failed' | 'unopened'
const failures = {
  changed: ['error.document.changed.title', 'error.document.changed.body'],
  failed: ['error.document.issue.title', 'error.document.issue.body'],
  unopened: ['error.file.open.title', 'error.file.open.body'],
} as const satisfies Record<Failure, readonly [string, string]>

/**
 * A document before it is printed (#96; spec #95, story 6; ADR 0018): as it will be on paper, in the client's language
 * until another is chosen. A final one is issued, and its PDF, which stays as it is, opens in a new tab to be printed
 * from; a draft has nothing to keep and is printed by the browser, with the word across it.
 */
export function PrintDocument({ me, document, onClose, onIssued = onClose }: PrintDocumentProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const preview = useQuery(documentPreviewQuery(me, document))
  const [chosen, setChosen] = useState<Language>()
  const [issuing, setIssuing] = useState(false)
  const [failure, setFailure] = useState<Failure>()
  const { data } = preview
  const contents = data?.contents
  const language = chosen ?? data?.language
  const isDraft = contents?.isDraft ?? false
  const failed = data === null ? 'changed' : failure

  const issue = async () => {
    if (!language) return
    setFailure(undefined)
    setIssuing(true)
    let why: Failure = 'unopened'
    const opened = await openInTab(async () => {
      const issued = await issueDocument(me, document, language)
      if (typeof issued === 'string') {
        why = issued
        return undefined
      }
      void queryClient.invalidateQueries({ queryKey: documentsKey(me) })
      return linkToDocument(me, issued.id)
    })
    setIssuing(false)
    if (!opened) {
      setFailure(why)
      return
    }
    toast({ title: t('toast.document.issued'), status: 'success' })
    onIssued()
  }

  return (
    <PrintPreview
      title={contents && language ? documentTitle(contents, language) : t(`document.kind.${document.kind}`)}
      printLabel={isDraft ? t('action.print') : t('document.issue')}
      closeLabel={t('action.close')}
      onClose={onClose}
      onPrint={isDraft ? undefined : () => void issue()}
      busy={issuing || preview.isPending}
      disabled={!contents}
      actions={
        language ? (
          // biome-ignore lint/a11y/useSemanticElements: the design system's button group; a fieldset draws a frame.
          <div className="vt-btn-group" role="group" aria-label={t('document.language')}>
            {languages.map((value) => (
              <Button
                key={value}
                size="sm"
                lang={value}
                aria-pressed={value === language}
                disabled={issuing}
                onClick={() => setChosen(value)}
              >
                {languageNames[value]}
              </Button>
            ))}
          </div>
        ) : undefined
      }
    >
      {failed ? (
        <div style={above}>
          <Banner status="danger" title={t(failures[failed][0])}>
            {t(failures[failed][1])}
          </Banner>
        </div>
      ) : null}
      {preview.isError ? (
        <div style={above}>
          <LoadProblem onRetry={() => void preview.refetch()} />
        </div>
      ) : null}
      {preview.isPending ? <Skeleton variant="block" lines={6} /> : null}
      {contents && language ? <DocumentSheet contents={contents} language={language} logo={data.logo} /> : null}
    </PrintPreview>
  )
}

/** Layout glue: what is said over the sheet is as wide as a banner reads well, in the middle as the sheet is. */
const above = { maxWidth: '40rem', margin: '0 auto var(--space-4)' }

type PrintButtonProps = Pick<PrintDocumentProps, 'me' | 'document'> &
  Pick<ButtonProps, 'icon' | 'aria-label'> & { children: string }

/** A button that opens a document's preview, for whoever may print. */
export function PrintButton({ me, document, icon = 'print', children, ...button }: PrintButtonProps) {
  const [open, setOpen] = useState(false)
  if (!can(me.practice.roles, 'issueDocuments')) return null
  return (
    <>
      <Button variant="ghost" size="sm" icon={icon} onClick={() => setOpen(true)} {...button}>
        {children}
      </Button>
      {open ? <PrintDocument me={me} document={document} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
