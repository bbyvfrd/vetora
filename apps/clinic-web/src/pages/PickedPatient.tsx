import { Button, Card } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import type { Picked } from './PatientPicker'

/** Whom the form under it is for, once chosen, and the way to choose another. */
export function PickedPatient({ picked, onChange }: { picked: Picked; onChange: () => void }) {
  const { t } = useTranslation()
  return (
    <Card
      title={t('patient.title')}
      actions={
        <Button variant="ghost" size="sm" icon="edit" onClick={onChange}>
          {t('appointment.change')}
        </Button>
      }
    >
      <p>
        <strong>{picked.patient.name}</strong> · {picked.client.name}
      </p>
    </Card>
  )
}
