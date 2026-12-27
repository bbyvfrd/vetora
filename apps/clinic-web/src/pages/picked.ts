import { useQuery } from '@tanstack/react-query'
import type { Me } from '@vetora/contracts'
import { useState } from 'react'
import { patientQuery } from '../api/patients'
import { fullName } from '../names'
import type { Picked } from './PatientPicker'

/**
 * Whom a form is for: the patient whose page it was opened from, until somebody else is picked. A dead patient, or one
 * nobody owns, is not taken up, and the form starts with the phone as it does from anywhere else.
 */
export function usePicked(me: Me, patientId: string | undefined) {
  const named = useQuery({ ...patientQuery(me, patientId ?? ''), enabled: patientId !== undefined })
  /** null once Change is pressed and nobody is picked yet. */
  const [picked, setPicked] = useState<Picked | null>()
  const { data } = named
  const from: Picked | undefined =
    data?.owner && data.lifeStatus === 'alive'
      ? { client: { id: data.owner.id, name: fullName(data.owner) }, patient: { id: data.id, name: data.name } }
      : undefined
  return {
    picked: picked === undefined ? from : (picked ?? undefined),
    pending: patientId !== undefined && picked === undefined && named.isPending,
    pick: (chosen: Picked) => setPicked(chosen),
    unpick: () => setPicked(null),
  }
}
