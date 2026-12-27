import { Banner, Button, DetailList, Dialog } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import { CopyButton } from './copy-button'
import type { MadePassword } from './StaffPage'
import { stacked } from './stacked'

/** The password a manager made for a colleague, with what else they sign in with: here once, and nowhere after (#102). */
export function StaffPasswordDialog({
  code,
  made: { displayName, handle, password },
  onClose,
}: {
  code: string
  made: MadePassword
  onClose: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog
      open
      size="sm"
      // Closed by the button alone: a stray click would lose the password.
      dismissible={false}
      title={t('staff.password.title', { name: displayName })}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('staff.password.done')}
        </Button>
      }
    >
      <div style={stacked}>
        <Banner status="warning" title={t('staff.password.once')}>
          {t('staff.password.body')}
        </Banner>
        <DetailList
          items={[
            { label: t('signin.clinicCode'), value: code },
            { label: t('staff.username'), value: handle },
            { label: t('staff.withPassword'), value: <code>{password}</code> },
          ]}
        />
        <CopyButton text={password} label={t('staff.password.copy')} copied={t('twoFactor.copied')} />
      </div>
    </Dialog>
  )
}
