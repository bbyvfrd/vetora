import { useNavigate } from '@tanstack/react-router'
import { PageHeader, Tabs } from '@vetora/ui'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** The tabs of Settings, each a page of its own at `/settings/<tab>`, in the order they are shown. */
const tabs = ['clinic', 'staff', 'prices', 'products', 'import'] as const
type SettingsTab = (typeof tabs)[number]

/** What every page of Settings stands in (spec #100): the title, the tab's own actions, and the tabs. */
export function SettingsPage({
  tab,
  actions,
  children,
}: {
  tab: SettingsTab
  actions?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <>
      <PageHeader title={t('settings.title')} actions={actions}>
        <Tabs
          label={t('settings.title')}
          idPrefix="settings"
          items={tabs.map((id) => ({ id, label: t(`settings.${id}`) }))}
          value={tab}
          onChange={(id) => void navigate({ to: `/settings/${id as SettingsTab}` })}
        />
      </PageHeader>
      {/* Layout glue: the panel is the page's body, whose own form bar may hold to the bottom. */}
      <div
        role="tabpanel"
        id={`settings-panel-${tab}`}
        aria-labelledby={`settings-tab-${tab}`}
        style={{ display: 'contents' }}
      >
        {children}
      </div>
    </>
  )
}
