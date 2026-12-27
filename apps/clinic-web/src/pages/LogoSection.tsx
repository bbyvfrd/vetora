import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ClinicSettings, LOGO_MAX_BYTES, LOGO_TYPES, type Me } from '@vetora/contracts'
import { Banner, Button, FormSection, Skeleton, toast } from '@vetora/ui'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { clinicQuery, logoQuery, sendLogo } from '../api/settings'
import { fileSize } from '../units'
import { LoadProblem } from './load-problem'
import { rowActions, stacked } from './stacked'

/** Why an image cannot be the logo: what it is, or its size. */
type Refused = 'logoType' | 'logoSize'

/** What can be told before it is sent; the API reads the first bytes, and may still answer that it is something else. */
const refusedBefore = (file: File): Refused | undefined => {
  if (file.type !== '' && !(LOGO_TYPES as readonly string[]).includes(file.type)) return 'logoType'
  return file.size > LOGO_MAX_BYTES ? 'logoSize' : undefined
}
/** A damaged image would leave a hole on every sheet, so it is opened here first. */
const opens = (file: File): Promise<boolean> =>
  createImageBitmap(file).then(
    (image) => {
      image.close()
      return true
    },
    () => false,
  )
const refusals: Record<number, Refused> = { 413: 'logoSize', 415: 'logoType' }

/** The clinic's logo, printed over its name (#104; spec #100, story 9; ADR 0020): put in place, replaced, taken off. */
export function LogoSection({ me, hash }: { me: Me; hash: string | null }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const picker = useRef<HTMLInputElement>(null)
  const [refused, setRefused] = useState<Refused>()
  const logo = useQuery({ ...logoQuery(me, hash ?? ''), enabled: hash !== null })
  const size = fileSize(t, LOGO_MAX_BYTES)
  const stands = (settings: ClinicSettings) => queryClient.setQueryData(clinicQuery(me).queryKey, settings)

  const change = useMutation({
    /** The image to put in place, or null to take the one there off. */
    mutationFn: async (file: File | null): Promise<Refused | undefined> => {
      if (file && !(await opens(file))) return 'logoType'
      const { data, response } = file
        ? await sendLogo(me, file)
        : await api.DELETE('/api/p/{practiceId}/settings/logo', { params: practiceParams(me) })
      if (data) stands(data)
      else if (file && refusals[response.status]) return refusals[response.status]
      else throw new Error(`the logo answered ${response.status}`)
    },
    onSuccess: (why, file) => {
      setRefused(why)
      if (!why) toast({ title: t(file ? 'toast.clinic.logo' : 'toast.clinic.logoRemoved'), status: 'success' })
    },
  })
  const choose = (file: File | undefined) => {
    if (!file) return
    change.reset()
    const why = refusedBefore(file)
    setRefused(why)
    if (!why) change.mutate(file)
  }

  return (
    <FormSection layout="side" columns={1} title={t('clinic.logo')} description={t('clinic.logoNote', { size })}>
      <div style={stacked}>
        {refused ? <Banner status="danger" title={t(`field.${refused}`, { size })} /> : null}
        {change.isError ? (
          <Banner status="danger" title={t('error.save.title')}>
            {t('error.load.body')}
          </Banner>
        ) : null}
        {hash === null ? null : logo.data ? (
          <div>
            {/* Data, not decoration: held to the height it is printed at, on the white of a sheet. */}
            <img
              src={logo.data}
              alt={t('clinic.logoNow')}
              style={{ maxHeight: 96, maxWidth: '100%', padding: 'var(--space-2)', background: 'white' }}
            />
          </div>
        ) : logo.isError ? (
          <LoadProblem onRetry={() => void logo.refetch()} />
        ) : (
          <Skeleton variant="block" />
        )}
        <div style={rowActions}>
          <Button
            icon="image"
            loading={change.isPending && change.variables !== null}
            onClick={() => picker.current?.click()}
          >
            {t(hash === null ? 'clinic.logoChoose' : 'clinic.logoReplace')}
          </Button>
          {hash === null ? null : (
            <Button loading={change.isPending && change.variables === null} onClick={() => change.mutate(null)}>
              {t('clinic.logoRemove')}
            </Button>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={t('clinic.logoChoose')}
            accept={LOGO_TYPES.join(',')}
            onChange={(event) => {
              choose(event.target.files?.[0])
              // The same file chosen again is a new choice.
              event.target.value = ''
            }}
          />
        </div>
      </div>
    </FormSection>
  )
}
