import type { DocumentContents } from '@vetora/contracts'
import type { Language } from '@vetora/i18n'
import { PrintSheet } from '@vetora/ui'
import type { ReactNode } from 'react'
import type { Logoed } from './parts.js'
import { CertificateSheet, ConsentSheet, DischargeSheet, InvoiceSheet, PrescriptionSheet } from './sheets.js'
import { wordsIn } from './words.js'

/** What a document is called, with its number when it has one: "Invoice No. 2026-0412". */
export function documentTitle(contents: DocumentContents, language: Language): string {
  const t = wordsIn(language)
  const number = contents.kind === 'invoice' ? contents.number : null
  return [t(`document.kind.${contents.kind}`), number && t('document.number', { number })].filter(Boolean).join(' ')
}

function sheetOf(say: Logoed, contents: DocumentContents): ReactNode {
  switch (contents.kind) {
    case 'prescription':
      return <PrescriptionSheet {...say} contents={contents} />
    case 'discharge_summary':
      return <DischargeSheet {...say} contents={contents} />
    case 'invoice':
      return <InvoiceSheet {...say} contents={contents} />
    case 'vaccination_certificate':
      return <CertificateSheet {...say} contents={contents} />
    case 'consent_form':
      return <ConsentSheet {...say} contents={contents} />
  }
}

export type DocumentSheetProps = {
  contents: DocumentContents
  language: Language
  /** The image `contents.clinic.logoHash` names, as a `data:` address; null for none. */
  logo: string | null
}

/** A document in a language, the same on screen and in the PDF (ADR 0004, ADR 0018); a draft says so across it. */
export function DocumentSheet({ contents, language, logo }: DocumentSheetProps) {
  const t = wordsIn(language)
  return (
    <PrintSheet
      paper={contents.kind === 'prescription' ? 'a5' : 'a4'}
      label={documentTitle(contents, language)}
      lang={language}
      mark={contents.isDraft ? t('document.draft') : undefined}
    >
      {sheetOf({ t, language, logo }, contents)}
    </PrintSheet>
  )
}
