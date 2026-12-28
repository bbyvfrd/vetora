import * as Sentry from '@sentry/react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { languages } from '@vetora/i18n'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { initErrorReporting, reportBroken } from '../sentry'
import { axeOptions, meOf, quietSchedule, type Routes, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const words = {
  az: { title: 'Bu səhifədə xəta baş verdi', again: 'Yenidən cəhd et', patients: 'Pasiyentlər' },
  ru: { title: 'На этой странице произошла ошибка', again: 'Повторить', patients: 'Пациенты' },
  en: { title: 'Something went wrong on this page', again: 'Try again', patients: 'Patients' },
}

/** What the web container writes to /config.json. */
const container = { sentryDsn: 'https://key@reports.example/1', environment: 'staging', release: 'abc123' }

/** What was sent to Sentry. */
const reported: string[] = []

/** The API in the test's routes, and Sentry beside it. */
function stubBoth(routes: Routes) {
  stubApi(fetchMock, routes)
  const answered = fetchMock.getMockImplementation()
  fetchMock.mockImplementation(async (input, init) => {
    if (input === '/config.json') return Response.json(container)
    if (!String(input instanceof Request ? input.url : input).startsWith('https://reports.example/')) {
      return (answered as typeof fetch)(input, init)
    }
    reported.push(typeof init?.body === 'string' ? init.body : new TextDecoder().decode(init?.body as Uint8Array))
    return Response.json({})
  })
}

const events = () =>
  reported.flatMap((envelope) => {
    const lines = envelope.split('\n')
    return lines.flatMap((line, at) =>
      line.startsWith('{"type":"event"') ? [JSON.parse(lines[at + 1] ?? '{}') as Record<string, unknown>] : [],
    )
  })

beforeAll(async () => {
  stubBoth({})
  await initErrorReporting()
})

beforeEach(() => {
  reported.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

/** Today, with an answer no page can show: the page breaks as it is drawn. */
const brokenToday = (language: 'az' | 'ru' | 'en'): Routes => {
  const me = meOf({ language })
  return {
    'GET /api/me': () => Response.json(me),
    ...quietSchedule(me),
    [`GET /api/p/${me.practice.id}/arrivals`]: () => Response.json({ arrivals: 'Rex, Leyla Aliyeva' }),
  }
}

// The first test: Sentry sends the same report once, however often the page breaks after that.
it('reports a page that breaks, with no name in it', async () => {
  const user = userEvent.setup()
  stubBoth(brokenToday('en'))
  const { router } = renderApp('/patients', reportBroken)
  // The browser's own fetch and history, which jsdom has not, leave these in the trail; the click below leaves its own.
  Sentry.addBreadcrumb({ category: 'fetch', data: { url: '/api/me?name=Leyla' } })
  Sentry.addBreadcrumb({ category: 'console', message: 'Leyla' })
  await user.click(await screen.findByRole('link', { name: 'Today' }))
  await screen.findByText(words.en.title)
  await waitFor(() => expect(events()).toHaveLength(1))

  expect(router.state.location.pathname).toBe('/')
  expect(events()[0]).toMatchObject({ environment: 'staging', release: 'abc123' })
  expect(events()[0]?.breadcrumbs).toEqual([expect.objectContaining({ category: 'fetch', data: { url: '/api/me' } })])
  expect(reported.join('\n')).not.toContain('Leyla')
})

it.each(languages)('says so inside the frame, and leads on, in %s', async (language) => {
  const user = userEvent.setup()
  const t = words[language]
  stubBoth(brokenToday(language))
  const { router } = renderApp('/', reportBroken)

  expect(await screen.findByText(t.title)).toBeVisible()
  expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  await user.click(screen.getByRole('link', { name: t.patients }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/patients'))
  expect(screen.queryByText(t.title)).toBeNull()
})

it('is shown again once it works', async () => {
  const user = userEvent.setup()
  const me = meOf({ language: 'en' })
  stubBoth(brokenToday('en'))
  renderApp('/', reportBroken)
  await screen.findByText(words.en.title)
  stubBoth({ 'GET /api/me': () => Response.json(me), ...quietSchedule(me) })
  await user.click(screen.getByRole('button', { name: words.en.again }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
})

it('is shown again to somebody who went on and comes back once it works', async () => {
  const user = userEvent.setup()
  const me = meOf({ language: 'en' })
  stubBoth(brokenToday('en'))
  const { router } = renderApp('/', reportBroken)
  await screen.findByText(words.en.title)
  await user.click(screen.getByRole('link', { name: words.en.patients }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/patients'))
  stubBoth({ 'GET /api/me': () => Response.json(me), ...quietSchedule(me) })
  await user.click(screen.getByRole('link', { name: 'Today' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
  expect(screen.queryByText(words.en.title)).toBeNull()
})

it('reports nothing when the API does not answer', async () => {
  stubBoth({ 'GET /api/me': () => 'offline' })
  renderApp('/', reportBroken)
  expect(await screen.findByRole('alert')).toBeVisible()
  await new Promise((done) => setTimeout(done, 200))
  expect(events()).toEqual([])
})
