import { useMutation } from '@tanstack/react-query'
import type { Imports, Me } from '@vetora/contracts'
import { Banner, Button, Dialog, toast } from '@vetora/ui'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { codeOf } from '../api/refusals'
import { addedBy, type MadeImport } from './import-added'
import { NotSaved } from './own-password'

/** What is asked before an import is taken back, and before the import is closed (#110; ADR 0021). */

type ChangeProps = { me: Me; onChanged: (now: Imports) => void; onClose: () => void }

type SureProps = {
  title: string
  back: string
  /** What the button that does it says. */
  sure: string
  busy: boolean
  onSure: () => void
  onClose: () => void
  children: ReactNode
}

function SureDialog({ title, back, sure, busy, onSure, onClose, children }: SureProps) {
  const { t } = useTranslation()
  return (
    <Dialog
      open
      size="sm"
      title={title}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{back}</Button>
          <Button variant="danger" loading={busy} onClick={onSure}>
            {sure}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  )
}

type UndoProps = ChangeProps & { made: MadeImport; onClosed: () => void }

export function UndoImportDialog({ me, made, onChanged, onClosed, onClose }: UndoProps) {
  const { t } = useTranslation()
  const undo = useMutation({
    mutationFn: async (): Promise<'undone' | 'used' | 'closed'> => {
      const { data, error, response } = await api.POST('/api/p/{practiceId}/imports/{importId}/revert', {
        params: { header: practiceParams(me).header, path: { practiceId: me.practice.id, importId: made.id } },
      })
      if (codeOf(error) === 'vetora.import_closed') return 'closed'
      if (response.status === 409) return 'used'
      if (!data) throw new Error(`undo import answered ${response.status}`)
      onChanged(data)
      return 'undone'
    },
    onSuccess: (outcome) => {
      if (outcome === 'used') return
      if (outcome === 'closed') onClosed()
      else toast({ title: t('toast.import.undone'), status: 'success' })
      onClose()
    },
  })
  return (
    <SureDialog
      title={t('confirm.importUndo.title')}
      back={t('confirm.importUndo.back')}
      sure={t('import.undo')}
      busy={undo.isPending}
      onSure={() => undo.mutate()}
      onClose={onClose}
    >
      {undo.isError ? <NotSaved /> : null}
      {undo.data === 'used' ? (
        <Banner status="danger" title={t('error.importUsed.title')}>
          {t('error.importUsed.body')}
        </Banner>
      ) : (
        <p>{t('confirm.importUndo.body', { what: addedBy(t, made) })}</p>
      )}
    </SureDialog>
  )
}

export function CloseImportDialog({ me, onChanged, onClose }: ChangeProps) {
  const { t } = useTranslation()
  const close = useMutation({
    mutationFn: async () => {
      const { data, response } = await api.POST('/api/p/{practiceId}/imports/close', { params: practiceParams(me) })
      if (!data) throw new Error(`close import answered ${response.status}`)
      onChanged(data)
    },
    onSuccess: () => {
      toast({ title: t('toast.import.closed'), status: 'success' })
      onClose()
    },
  })
  return (
    <SureDialog
      title={t('confirm.importClose.title')}
      back={t('confirm.importClose.back')}
      sure={t('import.close')}
      busy={close.isPending}
      onSure={() => close.mutate()}
      onClose={onClose}
    >
      {close.isError ? <NotSaved /> : null}
      <p>{t('confirm.importClose.body')}</p>
    </SureDialog>
  )
}
