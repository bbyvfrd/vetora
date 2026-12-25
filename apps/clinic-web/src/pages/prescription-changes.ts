import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type LineChange,
  LineDirections,
  type Me,
  type Prescription,
  type Products,
  type Visit,
  versionTag,
} from '@vetora/contracts'
import { useRef, useState } from 'react'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { doseBasisKey, visitPrescriptionsQuery } from '../api/prescriptions'
import { uuidv7 } from '../ids'
import { type Problem, useChanges } from './changes'

/**
 * What the Prescription card does (#43; `PrescriptionCard.tsx` draws it): the changes to a visit's prescriptions, and
 * the form open on one line of the draft. A form is held to what the vet saw when it opened: when a colleague changes
 * or removes that line, or issues the draft, the page reading it again never lets the form write over it unseen, nor
 * drops what is typed. It is a conflict like any other, until Refresh.
 */

export type Line = Prescription['lines'][number]
export type Product = Products['products'][number]

/** How much of a line is still to be dispensed; as fine as a quantity is written, past the noise binary fractions leave. */
export const leftToDispense = (line: Pick<Line, 'quantity' | 'dispensed'>) =>
  Number((line.quantity - line.dispensed).toFixed(3))

/** Whether the clinic still owes some of a line: of an issued prescription, not to buy at a pharmacy (#45). */
export const awaitsDispensing = ({ status }: Pick<Prescription, 'status'>, line: Line) =>
  status === 'issued' && line.suppliedByClinic && leftToDispense(line) > 0

export const draftOf = (prescriptions: Prescription[]) => prescriptions.find((item) => item.status === 'draft')

/** The visit's prescriptions and the changes to them, sent one at a time. */
export function usePrescriptions(me: Me, visit: Visit) {
  const queryClient = useQueryClient()
  const query = visitPrescriptionsQuery(me, visit.id)
  const prescriptions = useQuery(query)
  const latest = () => queryClient.getQueryData(query.queryKey) ?? []
  const { send, problem, clearProblem } = useChanges<Prescription>(
    (answer) =>
      queryClient.setQueryData(query.queryKey, (stored = []) =>
        stored.some((item) => item.id === answer.id)
          ? stored.map((item) => (item.id === answer.id ? answer : item))
          : [...stored, answer],
      ),
    // A refusal by a rule of the record means it moved on too: a colleague issued it, or started the draft.
    [412, 409],
  )
  // The next draft's id, kept until that draft is there, so a retry of its create changes nothing.
  const nextDraftId = useRef(uuidv7())

  /** The path of a prescription and the version the last change left it at, read when a change is sent. */
  const at = (prescriptionId: string) => {
    const stored = latest().find((item) => item.id === prescriptionId)
    if (!stored) throw new Error('a change to a prescription that is not there')
    return {
      path: { practiceId: me.practice.id, prescriptionId },
      header: { ...practiceParams(me).header, 'if-match': versionTag(stored.version) },
    }
  }

  return {
    prescriptions,
    problem,
    /** The prescriptions as they now stand, and the problem gone; undefined, and the problem left, when they cannot be read. */
    reload: async (): Promise<Prescription[] | undefined> => {
      // A dose that could not be worked out as asked, too: the weight may have changed.
      void queryClient.invalidateQueries({ queryKey: doseBasisKey(me, visit.id) })
      const { data, isError } = await prescriptions.refetch()
      if (isError) return undefined
      clearProblem()
      return data
    },
    /** A new line: on the draft, or with the draft itself when there is none yet. */
    add: (draft: Prescription | undefined, { lineId, ...line }: LineChange & { lineId: string; productId: string }) =>
      send(() => {
        if (draft) {
          const { path, header } = at(draft.id)
          return api.PUT('/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}', {
            params: { header, path: { ...path, lineId } },
            body: line,
          })
        }
        if (latest().some((item) => item.id === nextDraftId.current)) nextDraftId.current = uuidv7()
        return api.PUT('/api/p/{practiceId}/prescriptions/{prescriptionId}', {
          params: {
            ...practiceParams(me),
            path: { practiceId: me.practice.id, prescriptionId: nextDraftId.current },
          },
          body: { visitId: visit.id, line: { id: lineId, ...line } },
        })
      }),
    change: (prescriptionId: string, lineId: string, directions: LineChange) =>
      send(() => {
        const { path, header } = at(prescriptionId)
        return api.PUT('/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/directions', {
          params: { header, path: { ...path, lineId } },
          body: directions,
        })
      }),
    remove: (prescriptionId: string, lineId: string) =>
      send(() => {
        const { path, header } = at(prescriptionId)
        return api.POST('/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/remove', {
          params: { header, path: { ...path, lineId } },
        })
      }),
    issue: (prescriptionId: string) =>
      send(() => api.POST('/api/p/{practiceId}/prescriptions/{prescriptionId}/issue', { params: at(prescriptionId) })),
    cancel: (prescriptionId: string, reason: string) =>
      send(() =>
        api.POST('/api/p/{practiceId}/prescriptions/{prescriptionId}/cancel', {
          params: at(prescriptionId),
          body: { reason },
        }),
      ),
  }
}

export type Prescriptions = ReturnType<typeof usePrescriptions>

/** What the form is open on: a drug chosen in the search, with its new line's id, or a line as it stood then. */
type Opened = { product: Product; lineId: string; draftId?: string } | { line: Line }

const directionKeys = Object.keys(LineDirections.shape) as (keyof LineDirections)[]
const sameDirections = (one: Line, other: Line | undefined) =>
  other !== undefined && directionKeys.every((key) => one[key] === other[key])

/** The form open on one line of the draft: a new one, or one being changed. */
export function useLineForm(work: Prescriptions, draft: Prescription | undefined) {
  const [opened, setOpened] = useState<Opened>()
  const [saving, setSaving] = useState(false)

  // Our own save changes the line too, a moment before its form closes.
  const moved =
    !saving &&
    opened !== undefined &&
    ('line' in opened
      ? !sameDirections(
          opened.line,
          draft?.lines.find((item) => item.id === opened.line.id),
        )
      : opened.draftId !== undefined && opened.draftId !== draft?.id)

  return {
    opened,
    saving,
    /** What is typed was typed against something that has since changed: it is not sent until Refresh. */
    problem: moved ? ('conflict' as Problem) : undefined,
    openNew: (product: Product) => setOpened({ product, lineId: uuidv7(), draftId: draft?.id }),
    openLine: (line: Line) => setOpened({ line }),
    close: () => setOpened(undefined),
    /** Send what is typed. Whether it went through, the form then closed. */
    save: async (directions: LineChange): Promise<boolean> => {
      if (!opened || moved) return false
      const lineId = 'line' in opened ? opened.line.id : opened.lineId
      setSaving(true)
      // A new line can be there already: its answer was lost, and the page has since read it.
      const stored = draft?.lines.some((item) => item.id === lineId)
      const saved = await (draft && ('line' in opened || stored)
        ? work.change(draft.id, lineId, directions)
        : 'product' in opened
          ? work.add(draft, { lineId, productId: opened.product.id, ...directions })
          : false)
      setSaving(false)
      if (saved) setOpened(undefined)
      return saved
    },
    /**
     * After Refresh: the form goes on, against the draft the vet now sees. One whose line is gone closes; a new line
     * whose draft was issued is the first of the next one.
     */
    goOn: (now: Prescription | undefined) =>
      setOpened((before) => {
        if (!before) return undefined
        if ('product' in before) return { ...before, draftId: now?.id, lineId: now ? before.lineId : uuidv7() }
        const line = now?.lines.find((item) => item.id === before.line.id)
        return line && { line }
      }),
  }
}

export type LineForm = ReturnType<typeof useLineForm>
