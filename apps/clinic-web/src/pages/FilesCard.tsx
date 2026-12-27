import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  can,
  FILE_KINDS,
  FILE_MAX_BYTES,
  FILE_TYPES,
  type FileKind,
  type FileList,
  type Me,
  NewFile,
  type PatientFile,
} from '@vetora/contracts'
import {
  Banner,
  Button,
  Card,
  Dialog,
  EmptyState,
  formatDate,
  type IconName,
  Select,
  Skeleton,
  Timeline,
  toast,
} from '@vetora/ui'
import { useId, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { attachFile, filesQuery, linkToFile, looksAttachable, removeFile } from '../api/files'
import { uuidv7 } from '../ids'
import { wallClock } from '../time'
import { fileSize } from '../units'
import { ChangeProblem, useChanges } from './changes'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'

const isImage = (type: string) => type.startsWith('image/')
const iconOf = ({ kind, contentType }: PatientFile): IconName =>
  kind === 'consent_scan' ? 'signature' : isImage(contentType) ? 'image' : 'picture_as_pdf'

/** Why a file cannot be attached: what it is, or its size. */
type Refused = 'type' | 'size'

/** What can be told before it is sent; the API reads the first bytes, and may still answer that it is something else. */
const refusedBefore = (file: File): Refused | undefined =>
  !looksAttachable(file) ? 'type' : file.size > FILE_MAX_BYTES ? 'size' : undefined
const refusals: Record<number, Refused> = { 413: 'size', 415: 'type' }

type FilesCardProps = {
  me: Me
  patientId: string
  /** The visit whose files these are; left out on the patient's page, which shows every one. */
  visitId?: string
}

/**
 * The files of a patient, or of one of their visits (#87; spec #83, stories 12 and 13): lab results, photos, signed
 * consents, the newest first. One opens in a new tab, by a link that works for five minutes. One attached by mistake is
 * taken off, and no list shows it again. A visit's results often come after it is over, so they are attached then too.
 */
export function FilesCard({ me, patientId, visitId }: FilesCardProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = filesQuery(me, patientId)
  const loaded = useQuery(query)
  const picker = useRef<HTMLInputElement>(null)
  const [chosen, setChosen] = useState<File>()
  const [refused, setRefused] = useState<Refused>()
  const [removing, setRemoving] = useState<PatientFile>()
  const [unopened, setUnopened] = useState(false)
  const attaches = can(me.practice.roles, 'attachFiles')
  const changes = useChanges<FileList>((list) => queryClient.setQueryData(query.queryKey, list), [409])
  const files = loaded.data?.files.filter((file) => visitId === undefined || file.visitId === visitId)
  const nameOf = (file: PatientFile) => file.name || t('file.unnamed')

  /** The tab is opened by the press itself, or the browser would block it, and led to the file once the link is there. */
  const open = async (file: PatientFile) => {
    setUnopened(false)
    const tab = window.open('', '_blank')
    const url = await linkToFile(me, patientId, file.id)
    if (tab && url) {
      tab.opener = null
      tab.location.replace(url)
      return
    }
    tab?.close()
    setUnopened(true)
  }
  const remove = async (file: PatientFile) => {
    if (!(await changes.send(() => removeFile(me, patientId, file.id)))) return
    toast({ title: t('toast.file.removed'), status: 'success' })
    setRemoving(undefined)
  }
  const failed = (onReload?: () => void) => (
    <ChangeProblem
      problem={changes.problem}
      onReload={() => {
        onReload?.()
        changes.clearProblem()
        void loaded.refetch()
      }}
    />
  )

  return (
    <Card
      title={t('patient.files')}
      actions={
        attaches ? (
          <>
            <Button variant="ghost" size="sm" icon="attach_file" onClick={() => picker.current?.click()}>
              {t('file.attach')}
            </Button>
            <input
              ref={picker}
              type="file"
              hidden
              aria-label={t('file.attach')}
              accept={FILE_TYPES.join(',')}
              onChange={(event) => {
                changes.clearProblem()
                const file = event.target.files?.[0]
                setChosen(file)
                setRefused(file && refusedBefore(file))
                // The same file chosen again is a new choice.
                event.target.value = ''
              }}
            />
          </>
        ) : undefined
      }
    >
      <div style={stacked} aria-busy={loaded.isPending || undefined}>
        {unopened ? (
          <Banner status="danger" title={t('error.file.open.title')}>
            {t('error.file.open.body')}
          </Banner>
        ) : null}
        {loaded.isError ? <LoadProblem onRetry={() => void loaded.refetch()} /> : null}
        {loaded.isPending ? <Skeleton variant="block" lines={2} /> : null}
        {files?.length === 0 ? <EmptyState size="sm" icon="attach_file" title={t('empty.files.title')} /> : null}
        {files && files.length > 0 ? (
          <Timeline
            label={t('patient.files')}
            items={files.map((file) => ({
              id: file.id,
              title: nameOf(file),
              date: `${formatDate(wallClock(file.uploadedAt, me.practice.timeZone))} · ${file.uploadedBy.displayName}`,
              detail: `${t(`file.kind.${file.kind}`)} · ${fileSize(t, file.sizeBytes)}`,
              icon: iconOf(file),
              action: (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="open_in_new"
                    aria-label={`${t('file.open')}: ${nameOf(file)}`}
                    onClick={() => void open(file)}
                  >
                    {t('file.open')}
                  </Button>
                  {attaches ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="close"
                      iconOnly
                      aria-label={`${t('confirm.fileRemove.button')}: ${nameOf(file)}`}
                      onClick={() => {
                        changes.clearProblem()
                        setRemoving(file)
                      }}
                    >
                      {t('confirm.fileRemove.button')}
                    </Button>
                  ) : null}
                </>
              ),
            }))}
          />
        ) : null}
      </div>
      {chosen ? (
        <AttachDialog
          file={chosen}
          sending={changes.sending}
          failed={failed}
          refused={refused}
          onAttach={(id, kind) =>
            changes.send(async () => {
              const answer = await attachFile(me, patientId, { id, file: chosen, kind, visitId })
              setRefused(refusals[answer.response.status])
              return answer
            })
          }
          onClose={() => {
            changes.clearProblem()
            setChosen(undefined)
          }}
        />
      ) : null}
      {removing ? (
        <Dialog
          open
          size="sm"
          title={t('confirm.fileRemove.title')}
          onClose={() => setRemoving(undefined)}
          closeLabel={t('action.close')}
          footer={
            <>
              <Button onClick={() => setRemoving(undefined)}>{t('confirm.fileRemove.back')}</Button>
              <Button variant="danger" loading={changes.sending} onClick={() => void remove(removing)}>
                {t('confirm.fileRemove.button')}
              </Button>
            </>
          }
        >
          {failed()}
          <p style={{ overflowWrap: 'anywhere' }}>{t('confirm.fileRemove.body', { file: nameOf(removing) })}</p>
        </Dialog>
      ) : null}
    </Card>
  )
}

type AttachDialogProps = {
  file: File
  refused?: Refused
  sending: boolean
  /** Why the last try was not saved, its button calling what it is given too. */
  failed: (onReload: () => void) => React.ReactNode
  /** Attach it under the id made with the dialog, so a second try attaches it once. */
  onAttach: (id: string, kind: FileKind) => Promise<boolean>
  onClose: () => void
}

const WhatItIs = NewFile.pick({ kind: true })
type WhatItIs = Pick<NewFile, 'kind'>

/** The file chosen, and what it is; or why it cannot be attached. */
function AttachDialog({ file, refused, sending, failed, onAttach, onClose }: AttachDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [id, setId] = useState(uuidv7)
  const { control, handleSubmit } = useForm<WhatItIs>({
    resolver: zodResolver(WhatItIs),
    defaultValues: { kind: isImage(file.type) ? 'photo' : 'lab_pdf' },
  })
  const attach = async ({ kind }: WhatItIs) => {
    if (!(await onAttach(id, kind))) return
    toast({ title: t('toast.file.attached'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      title={t('file.attach')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!sending}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          {refused ? null : (
            <Button variant="primary" type="submit" form={formId} loading={sending}>
              {t('action.save')}
            </Button>
          )}
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(attach)}>
        {/* Under the id tried, one whose answer was lost may be there already: what follows is another. */}
        {refused ? null : failed(() => setId(uuidv7()))}
        {refused ? (
          <Banner status="danger" title={t(`error.file.${refused}.title`)}>
            {t(`error.file.${refused}.body`, { size: fileSize(t, FILE_MAX_BYTES) })}
          </Banner>
        ) : null}
        <p style={{ margin: 0, overflowWrap: 'anywhere' }}>
          {t('file.sized', { name: file.name, size: fileSize(t, file.size) })}
        </p>
        {refused ? null : (
          <Controller
            control={control}
            name="kind"
            render={({ field }) => (
              <Select
                label={t('file.kindTitle')}
                required
                {...field}
                options={FILE_KINDS.map((value) => ({ value, label: t(`file.kind.${value}`) }))}
              />
            )}
          />
        )}
      </form>
    </Dialog>
  )
}
