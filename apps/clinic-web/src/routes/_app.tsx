import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  createFileRoute,
  type ErrorComponentProps,
  Outlet,
  redirect,
  useLocation,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import { type Action, can, type StaffRole } from '@vetora/contracts'
import { AppShell, type IconName, NavRail, Toaster } from '@vetora/ui'
import { type MouseEvent, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocationOf } from '../api/practice'
import logo from '../assets/vetora-logo-horizontal-reversed.svg'
import { startKeeping } from '../drafts'
import { setLanguage } from '../i18n'
import { leftAlone, rememberPlace, useIdleLock, useOtherTabs } from '../idle-lock'
import { PageFailed } from '../pages/PageFailed'
import { meQuery } from '../session'
import { requireSession } from '../session-guard'

/**
 * The signed in pages: the guard asks `/api/me` before any of them loads and sends a person with no session to the
 * sign in page (spec #18, "Web app"), or to what they have to do first (ADR 0019, ADR 0020), and locks a computer that
 * was left alone (#103); the shell frames them all.
 */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    const me = await requireSession(context.queryClient)
    if (me.mustDo) throw redirect({ to: me.mustDo === 'choosePassword' ? '/choose-password' : '/two-factor' })
    if (leftAlone(me)) {
      rememberPlace(me.id, location.href)
      throw redirect({ to: '/locked' })
    }
    startKeeping()
  },
  component: AppLayout,
  errorComponent: FrameFailed,
})

/**
 * The places the rail lists: routed ones only, each arriving with its slice (spec #9, "The shell replaces the
 * placeholder"): the Dashboard (#114) for a manager, Today, the signed in home, the Schedule (#80), the due list (#93), the patients (#84), then the clients (#62) and the sales (#76) for those who take
 * payments, the till (#64) for those who close its day, the stock (#69) for those who may read the medicines, the controlled drugs
 * for those who may read their register (#56), then the status page. An item's label is its page's title key, and its
 * icon comes from the set by meaning.
 */
const places = [
  { id: 'dashboard', to: '/dashboard', icon: 'dashboard', title: 'dashboard.title', action: 'readDashboard' },
  { id: 'today', to: '/', icon: 'today', title: 'today.title' },
  { id: 'schedule', to: '/schedule', icon: 'calendar_month', title: 'schedule.title', action: 'keepSchedule' },
  { id: 'due', to: '/due', icon: 'event_repeat', title: 'due.title', action: 'keepDueList' },
  { id: 'patients', to: '/patients', icon: 'pets', title: 'patients.title', action: 'readRecords' },
  { id: 'clients', to: '/clients', icon: 'groups', title: 'clients.title', action: 'invoiceAndTakePayment' },
  { id: 'sales', to: '/sales', icon: 'sell', title: 'sales.title', action: 'invoiceAndTakePayment' },
  { id: 'till', to: '/till', icon: 'point_of_sale', title: 'till.title', action: 'closeDay' },
  { id: 'stock', to: '/stock', icon: 'inventory_2', title: 'stock.title', action: 'readMedicines' },
  {
    id: 'controlled-drugs',
    to: '/controlled-drugs',
    icon: 'medication',
    title: 'register.title',
    action: 'readRegister',
  },
  { id: 'settings', to: '/settings', icon: 'settings', title: 'settings.title', action: 'keepStaff' },
  { id: 'status', to: '/status', icon: 'info', title: 'health.title' },
] as const satisfies readonly { id: string; to: string; icon: IconName; title: string; action?: Action }[]

/** A click meant for this page: the main button with no modifier, so a new tab or a copied address work as for any link. */
function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/**
 * The frame of every signed in screen (ticket #12): the design system's AppShell with the rail on the left, its brand
 * the reversed logo, one section of routed places, and at its foot the account entry (spec #18): the person's name,
 * their roles and clinic under it, opening their profile, where their language and Sign out are. The interface
 * speaks the language saved to their login, whatever this computer chose before (story 12).
 */
function AppLayout() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const pathname = useLocation({ select: (location) => location.pathname })
  const { data: me } = useSuspenseQuery(meQuery)
  const branch = useLocationOf(me)

  useEffect(() => {
    if (i18n.language !== me.language) setLanguage(me.language)
  }, [i18n.language, me.language])

  const router = useRouter()
  const queryClient = useQueryClient()
  const toLock = useCallback(
    (heard?: true) => {
      rememberPlace(me.id, router.state.location.href)
      // In place of the page it hides, so that Back never leads to the lock.
      void navigate({ to: '/locked', search: heard ? { heard } : {}, replace: true })
    },
    [me.id, navigate, router],
  )
  useIdleLock(me, toLock)
  useOtherTabs(
    useCallback(
      (state) => {
        if (state === 'locked') toLock(true)
        // This page's person signed out in another tab: nothing of theirs stays on the screen here either.
        if (state === 'signedOut') void navigate({ to: '/sign-in', replace: true }).then(() => queryClient.clear())
      },
      [toLock, navigate, queryClient],
    ),
  )

  const go = (to: string) => (event: MouseEvent) => {
    if (!isPlainClick(event)) return
    event.preventDefault()
    void navigate({ to })
  }
  const offered = places.filter((place) => !('action' in place) || can(me.practice.roles, place.action))
  const roles = me.practice.roles.map((role: StaffRole) => t(`role.${role}`)).join(', ')

  return (
    <AppShell
      skipLabel={t('shell.skipToContent')}
      nav={
        <NavRail
          label={t('shell.navigation')}
          brand={<img src={logo} alt={t('app.name')} />}
          sections={[
            {
              items: offered.map((place) => ({
                id: place.id,
                label: t(place.title),
                icon: place.icon,
                href: place.to,
              })),
            },
            // Who has a PIN can leave the computer to the next person (#103).
            ...(me.hasPin
              ? [{ items: [{ id: 'lock', label: t('lock.action'), icon: 'lock' as const, href: '/locked' }] }]
              : []),
          ]}
          activeId={places.find(({ to }) => to === pathname || (to !== '/' && pathname.startsWith(`${to}/`)))?.id}
          onNavigate={(id, event) => {
            if (id === 'lock' && isPlainClick(event)) {
              event.preventDefault()
              toLock()
            }
            const place = places.find((item) => item.id === id)
            if (place) go(place.to)(event)
          }}
          account={{
            name: me.displayName,
            // Where the work is: the branch, once there is more than one.
            detail: `${roles} · ${me.locations.length > 1 ? branch?.name : me.practice.name}`,
            href: '/profile',
            onClick: go('/profile'),
          }}
        />
      }
    >
      <Outlet />
      {/* The one toaster of the signed in pages: a confirmation outlives the page that saved (New visit's Save). */}
      <Toaster label={t('notifications.label')} closeLabel={t('action.close')} />
    </AppShell>
  )
}

/** The frame itself could not be shown: there is nothing around the page to go on from. */
function FrameFailed(props: ErrorComponentProps) {
  return (
    <main>
      <PageFailed {...props} />
    </main>
  )
}
