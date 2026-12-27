import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import {
  type Me,
  type NewProtocol,
  PREVENTIVE_KINDS,
  PROTOCOL_NAME_MAX,
  PreventiveKind,
  type ProtocolChange,
  ProtocolInterval,
  type Protocols,
} from '@vetora/contracts'
import type { Language } from '@vetora/i18n'
import { Button, Dialog, Select, Switch, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { type Control, Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { against } from '../api/patients'
import { practiceParams } from '../api/practice'
import { protocolsQuery } from '../api/protocols'
import { uuidv7 } from '../ids'
import { nameIn } from '../names'
import { ChangeProblem, useChanges } from './changes'
import type { Species } from './registration-fields'
import { stacked } from './stacked'
import { asTyped, typedNumber } from './typed-number'

type Protocol = Protocols['protocols'][number]

type ProtocolDialogProps = {
  me: Me
  species: Species[]
  /** The protocol to change; null for a new one. */
  protocol: Protocol | null
  onClose: () => void
}

const young = ProtocolInterval.shape.young.unwrap().shape
/** A typed number, or blank for none. */
const optional = <Bounds extends z.ZodType<number, number>>(bounds: Bounds) =>
  z
    .string()
    .trim()
    .pipe(
      z
        .literal('')
        .transform(() => null)
        .or(typedNumber.pipe(bounds)),
    )
const Fields = z
  .object({
    speciesId: z.uuid(),
    kind: PreventiveKind,
    name: z.string().trim().min(1).max(PROTOCOL_NAME_MAX),
    days: typedNumber.pipe(ProtocolInterval.shape.days),
    youngUntil: optional(young.untilWeeks),
    youngDays: optional(young.days),
    active: z.boolean(),
  })
  .superRefine(({ youngUntil, youngDays }, ctx) => {
    if ((youngUntil === null) === (youngDays === null)) return
    ctx.addIssue({ code: 'custom', path: [youngUntil === null ? 'youngUntil' : 'youngDays'] })
  })
type Typed = z.input<typeof Fields>

/**
 * A protocol: what it is for, and how long until the next one (#92; PT-3). Its name is written in the screen's language,
 * the others it has staying as they are. What was recorded under it keeps its dates.
 */
export function ProtocolDialog({ me, species, protocol, onClose }: ProtocolDialogProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.language as Language
  const queryClient = useQueryClient()
  const formId = useId()
  const [id, setId] = useState(() => protocol?.id ?? uuidv7())
  const query = protocolsQuery(me)
  const changes = useChanges<Protocols>((answer) => queryClient.setQueryData(query.queryKey, answer), [404, 409, 412])
  const { control, formState, handleSubmit } = useForm<Typed, unknown, z.output<typeof Fields>>({
    resolver: zodResolver(Fields),
    mode: 'onTouched',
    defaultValues: {
      speciesId: protocol?.speciesId ?? '',
      kind: protocol?.kind ?? 'vaccine',
      name: protocol ? nameIn(protocol.name, language) : '',
      days: asTyped(protocol?.interval.days),
      youngUntil: asTyped(protocol?.interval.young?.untilWeeks),
      youngDays: asTyped(protocol?.interval.young?.days),
      active: protocol?.active ?? true,
    },
  })
  const path = { practiceId: me.practice.id, protocolId: id }
  const add = (body: NewProtocol) =>
    api.PUT('/api/p/{practiceId}/preventive/protocols/{protocolId}', { params: { ...practiceParams(me), path }, body })
  const change = (version: number, body: ProtocolChange) =>
    api.PUT('/api/p/{practiceId}/preventive/protocols/{protocolId}/entry', {
      params: { path, header: against(me, version) },
      body,
    })
  const save = handleSubmit(async ({ speciesId, kind, days, youngUntil, youngDays, active, ...typed }) => {
    const name = { ...(protocol?.name ?? { az: null, ru: null, en: null }), [language]: typed.name }
    const interval = {
      days,
      young: youngUntil === null || youngDays === null ? null : { untilWeeks: youngUntil, days: youngDays },
    }
    const saved = await changes.send(() =>
      protocol ? change(protocol.version, { name, interval, active }) : add({ speciesId, kind, name, interval }),
    )
    if (!saved) return
    toast({ title: t('toast.protocol.saved'), status: 'success' })
    onClose()
  })
  return (
    <Dialog
      open
      title={t(protocol ? 'protocol.edit' : 'protocol.add')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={changes.sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={save}>
        <ChangeProblem
          problem={changes.problem}
          onReload={() => {
            void queryClient.invalidateQueries({ queryKey: query.queryKey })
            changes.clearProblem()
            // A new one keeps what is typed, under another id; a changed one is opened again as it now stands.
            if (protocol) onClose()
            else setId(uuidv7())
          }}
        />
        {protocol ? null : (
          <>
            <Controller
              control={control}
              name="speciesId"
              render={({ field, fieldState }) => (
                <Select
                  label={t('patient.species')}
                  required
                  placeholder={t('action.select')}
                  options={species.map((item) => ({ value: item.id, label: nameIn(item.name, language) }))}
                  {...field}
                  error={fieldState.error && t('field.required')}
                />
              )}
            />
            <Controller
              control={control}
              name="kind"
              render={({ field }) => (
                <Select
                  label={t('protocol.kindTitle')}
                  required
                  options={PREVENTIVE_KINDS.map((kind) => ({ value: kind, label: t(`protocol.kind.${kind}`) }))}
                  {...field}
                />
              )}
            />
          </>
        )}
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <TextField
              label={t('protocol.name')}
              required
              autoComplete="off"
              maxLength={PROTOCOL_NAME_MAX}
              {...field}
              error={fieldState.error && t('field.protocolName')}
            />
          )}
        />
        <NumberField
          control={control}
          name="days"
          label={t('protocol.interval')}
          error={t('field.interval')}
          required
        />
        <NumberField
          control={control}
          name="youngUntil"
          label={t('protocol.youngUntil')}
          hint={t('protocol.youngHint')}
          error={t('field.youngUntil')}
        />
        <NumberField
          control={control}
          name="youngDays"
          label={t('protocol.youngInterval')}
          error={t('field.interval')}
        />
        {protocol ? (
          <Controller
            control={control}
            name="active"
            render={({ field }) => (
              <Switch
                label={t('protocol.offered')}
                hint={t('protocol.offeredHint')}
                name={field.name}
                checked={field.value}
                onChange={(event) => field.onChange(event.target.checked)}
              />
            )}
          />
        ) : null}
      </form>
    </Dialog>
  )
}

type NumberFieldProps = {
  control: Control<Typed, unknown, z.output<typeof Fields>>
  name: 'days' | 'youngUntil' | 'youngDays'
  label: string
  hint?: string
  /** Said when what is typed is not a number it may be. */
  error: string
  required?: boolean
}

function NumberField({ control, name, label, hint, error, required }: NumberFieldProps) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={label}
          hint={hint}
          required={required}
          inputMode="numeric"
          autoComplete="off"
          {...field}
          error={fieldState.error && error}
        />
      )}
    />
  )
}
