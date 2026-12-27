import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { APPOINTMENT_TEXT_MAX, can, UnbookedArrival } from '@vetora/contracts'
import {
  Button,
  FormActions,
  FormSection,
  PageBody,
  PageHeader,
  RadioGroup,
  Select,
  Skeleton,
  TextField,
  toast,
} from '@vetora/ui'
import { type MouseEvent, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { scheduleKey, scheduleSetupQuery, startVisit } from '../api/schedule'
import { visitsTodayKey } from '../api/visits'
import { uuidv7 } from '../ids'
import { meQuery } from '../session'
import { isDeceased } from './changes'
import { PatientPicker, type Picked } from './PatientPicker'
import { PickedPatient } from './PickedPatient'
import { usePicked } from './picked'
import { stacked } from './stacked'
import { AlreadyQueued, Deceased, TurnProblem } from './turns'

const route = getRouteApi('/_app/visits/new')

/** The arrival's own fields; nobody in particular to wait for is a blank. */
const ArrivalFields = UnbookedArrival.pick({ kind: true, reason: true }).extend({
  veterinarianId: z.preprocess((value) => (value === '' ? null : value), UnbookedArrival.shape.veterinarianId),
})
type ArrivalValues = z.output<typeof ArrivalFields>

const KINDS = ArrivalFields.shape.kind.options

/**
 * New visit (#21, #81; spec #79, stories 7 and 10): somebody who came without an appointment, found by phone or
 * registered, or taken from the page it was opened from, then how they came, who they wait for and why. Add to queue puts them there; a vet can start the visit at
 * once, which has its arrival and its reason all the same (SC-1). The ids are made with the page, so a second try
 * changes nothing.
 */
export function NewVisitPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const formId = useId()
  const { data: me } = useSuspenseQuery(meQuery)
  const setup = useQuery(scheduleSetupQuery(me))
  const { picked, pending, pick, unpick } = usePicked(me, route.useSearch().patient)
  const [ids, setIds] = useState(newIds)
  const starts = can(me.practice.roles, 'conductEncounter')
  const { control, handleSubmit } = useForm<z.input<typeof ArrivalFields>, unknown, ArrivalValues>({
    resolver: zodResolver(ArrivalFields),
    defaultValues: { kind: 'walk_in', veterinarianId: starts ? me.id : '', reason: '' },
  })

  const toToday = () => navigate({ to: '/' })
  const add = useMutation({
    /** Add them to the Queue or, for a vet who sees them at once, start the visit. */
    mutationFn: async ({ whom, values, start }: { whom: Picked; values: ArrivalValues; start: boolean }) => {
      const { veterinarianId, ...said } = values
      const who = {
        client: { type: 'existing', id: whom.client.id },
        patient: { type: 'existing', id: whom.patient.id },
        ...said,
      } as const
      if (start) {
        const { response, error } = await startVisit(me, ids.visit, who)
        if (isDeceased(error)) throw new Deceased()
        if (!response.ok) throw new Error(`start visit answered ${response.status}`)
        return
      }
      const { response, error } = await api.PUT('/api/p/{practiceId}/arrivals/{arrivalId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, arrivalId: ids.arrival } },
        body: { ...who, veterinarianId },
      })
      if (isDeceased(error)) throw new Deceased()
      // Whoever waits already, or was added by an earlier try whose answer was lost.
      if (response.status === 409) throw new AlreadyQueued()
      if (!response.ok) throw new Error(`arrival answered ${response.status}`)
    },
    onSuccess: (_, { start }) => {
      if (start) return navigate({ to: '/visits/$visitId', params: { visitId: ids.visit } })
      toast({ title: t('toast.queue.added'), status: 'success' })
      return toToday()
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: scheduleKey(me) })
      void queryClient.invalidateQueries({ queryKey: visitsTodayKey(me) })
    },
  })
  const send = (start: boolean) =>
    handleSubmit((values) => {
      if (picked) add.mutate({ whom: picked, values, start })
    })

  return (
    <>
      <PageHeader
        title={t('newVisit.title')}
        back={{
          label: t('today.title'),
          href: '/',
          onClick: (event: MouseEvent) => {
            event.preventDefault()
            void toToday()
          },
        }}
      />
      <PageBody width="narrow">
        {picked ? (
          <>
            <PickedPatient
              picked={picked}
              onChange={() => {
                unpick()
                // Another patient is another arrival, whatever became of the first try.
                setIds(newIds())
              }}
            />
            <form id={formId} noValidate style={stacked} onSubmit={send(false)}>
              <TurnProblem error={add.error} />
              <FormSection title={t('queue.title')}>
                <Controller
                  control={control}
                  name="kind"
                  render={({ field }) => (
                    <RadioGroup
                      label={t('queue.kind.title')}
                      orientation="horizontal"
                      name={field.name}
                      value={field.value}
                      onChange={field.onChange}
                      options={KINDS.map((kind) => ({ value: kind, label: t(`queue.kind.${kind}`) }))}
                    />
                  )}
                />
                <Controller
                  control={control}
                  name="veterinarianId"
                  render={({ field }) => (
                    <Select
                      label={t('queue.vet')}
                      {...field}
                      value={typeof field.value === 'string' ? field.value : ''}
                      options={[
                        { value: '', label: t('queue.anyVet') },
                        ...(setup.data?.veterinarians ?? (starts ? [me] : [])).map((vet) => ({
                          value: vet.id,
                          label: vet.displayName,
                        })),
                      ]}
                    />
                  )}
                />
                <Controller
                  control={control}
                  name="reason"
                  render={({ field }) => (
                    <TextField
                      className="vt-span-all"
                      label={t('visit.section.reasonForVisit')}
                      maxLength={APPOINTMENT_TEXT_MAX}
                      autoComplete="off"
                      {...field}
                    />
                  )}
                />
              </FormSection>
            </form>
          </>
        ) : pending ? (
          <Skeleton variant="block" lines={2} />
        ) : (
          <PatientPicker me={me} onPicked={pick} />
        )}
      </PageBody>
      {picked ? (
        <FormActions>
          <Button onClick={() => void toToday()}>{t('newVisit.cancel')}</Button>
          <Button
            variant={starts ? 'secondary' : 'primary'}
            type="submit"
            form={formId}
            loading={add.isPending && !add.variables.start}
          >
            {t('queue.add')}
          </Button>
          {starts ? (
            <Button
              variant="primary"
              icon="stethoscope"
              loading={add.isPending && add.variables.start}
              onClick={() => void send(true)()}
            >
              {t('visit.start')}
            </Button>
          ) : null}
        </FormActions>
      ) : null}
    </>
  )
}

const newIds = () => ({ arrival: uuidv7(), visit: uuidv7() })
