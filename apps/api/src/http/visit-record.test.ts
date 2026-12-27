import type { AmendmentList, DiagnosisList, PatientRecord, Visit } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../platform/db/migrator.js'
import {
  databaseTestsEnabled,
  resetTestDatabase,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import { type ApiPractice, type Login, provisionApiPractice, registerPatient } from '../test-support.js'

/** A visit's diagnoses and amendments through the API (#86; spec #83, stories 10 and 11; CR-1, CR-6), seam 2. */
describe.skipIf(!databaseTestsEnabled())('what a visit concluded, and its amendments (#86, seam 2)', () => {
  let urls: TestDatabaseUrls
  let practice: ApiPractice
  let vet: Login
  let colleague: Login
  let assistant: Login
  let desk: Login

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    vet = await practice.addStaff('leyla', ['veterinarian'], { name: 'Leyla Həsənova' })
    colleague = await practice.addStaff('rauf', ['veterinarian'], { name: 'Rauf Kərimov' })
    assistant = await practice.addStaff('tural', ['assistant'])
    desk = await practice.addStaff('desk', ['receptionist'])
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
  })

  const put = (path: string, body: unknown, login = vet) => practice.request(login, path, { method: 'PUT', body })
  const read = async <T>(path: string) => (await (await practice.request(vet, path)).json()) as T
  const visitOf = (id: string) => read<Visit>(`/visits/${id}`)

  /** A visit of a new patient's, its note written. */
  async function drafted() {
    const { clientId, patientId } = await registerPatient(practice, desk)
    const visitId = uuidv7()
    const who = { client: { type: 'existing', id: clientId }, patient: { type: 'existing', id: patientId } }
    expect((await put(`/visits/${visitId}`, who)).status).toBe(200)
    const note = {
      reasonForVisit: 'Qulağını qaşıyır',
      anamnesis: '',
      examination: '',
      diagnosis: 'Otit?',
      treatment: 'Surolan 5 damcı',
      recommendations: '',
    }
    const { version } = await visitOf(visitId)
    const saved = await practice.request(vet, `/visits/${visitId}/note`, {
      method: 'PUT',
      body: note,
      headers: { 'if-match': `"${version}"` },
    })
    expect(saved.status).toBe(200)
    return { visitId, patientId, clientId }
  }
  async function complete(visitId: string) {
    const { version } = await visitOf(visitId)
    const done = await practice.request(vet, `/visits/${visitId}/complete`, {
      method: 'POST',
      headers: { 'if-match': `"${version}"` },
    })
    expect(done.status).toBe(200)
  }

  it('CR-6: a diagnosis is listed, opens a problem of the patient under its own words, and is taken off a draft', async () => {
    const { visitId, patientId } = await drafted()
    const [id, problemId] = [uuidv7(), uuidv7()]
    const path = `/visits/${visitId}/diagnoses/${id}`
    const otitis = { text: 'Otitis externa', kind: 'working', problemId }
    expect((await put(path, otitis, desk)).status).toBe(403)
    const added = (await (await put(path, otitis, assistant)).json()) as DiagnosisList
    expect(added.diagnoses).toEqual([{ id, ...otitis }])
    // The same request again changes nothing; another under its id is refused.
    expect((await put(path, otitis)).status).toBe(200)
    expect((await put(path, { ...otitis, kind: 'definitive' })).status).toBe(409)
    const second = { text: 'Dermatit', kind: 'definitive', problemId: null }
    const kept = `/visits/${visitId}/diagnoses/${uuidv7()}`
    expect((await put(kept, second)).status).toBe(200)
    expect((await visitOf(visitId)).diagnoses.map(({ text }) => text)).toEqual(['Otitis externa', 'Dermatit'])
    const page = await read<PatientRecord>(`/patients/${patientId}`)
    expect(page.problems).toMatchObject([{ id: problemId, title: 'Otitis externa', openedAtVisitId: visitId }])
    expect(page.visits[0]?.diagnosis).toBe('Otitis externa, Dermatit')

    const remove = () => practice.request(assistant, `${path}/remove`, { method: 'POST' })
    expect((await remove()).status).toBe(200)
    expect(((await (await remove()).json()) as DiagnosisList).diagnoses.map(({ text }) => text)).toEqual(['Dermatit'])
    expect((await read<PatientRecord>(`/patients/${patientId}`)).problems).toHaveLength(1)
    expect((await practice.request(vet, `/visits/${uuidv7()}/diagnoses/${id}/remove`, { method: 'POST' })).status).toBe(
      404,
    )
    expect((await put(`/visits/${uuidv7()}/diagnoses/${uuidv7()}`, second)).status).toBe(404)

    await complete(visitId)
    const late = await put(`/visits/${visitId}/diagnoses/${uuidv7()}`, { ...second, problemId: uuidv7() })
    expect(await late.json()).toMatchObject({ status: 409, code: 'vetora.frozen_record' })
    // One added while it was a draft, its answer lost, is there: sent again it changes nothing. One taken off is not.
    expect((await put(kept, second)).status).toBe(200)
    expect((await put(path, otitis)).status).toBe(409)
    // Nothing of the refused request stays, the problem it would have opened neither.
    expect((await read<PatientRecord>(`/patients/${patientId}`)).problems).toHaveLength(1)
  })

  it('CR-1: any vet amends a completed visit, saying why; the visit keeps its note, and the page reads the new text', async () => {
    const { visitId, patientId } = await drafted()
    const amend = (body: Record<string, unknown>, id = uuidv7(), login = colleague) =>
      put(`/visits/${visitId}/amendments/${id}`, { reason: 'Səhv doza yazılıb', ...body }, login)
    const dose = { section: 'treatment', priorText: 'Surolan 5 damcı', newText: 'Surolan 3 damcı' }
    expect(await (await amend(dose)).json()).toMatchObject({ status: 409, code: 'vetora.not_finalised' })
    await complete(visitId)
    expect((await amend(dose, uuidv7(), assistant)).status).toBe(403)

    const id = uuidv7()
    const answer = (await (await amend(dose, id)).json()) as AmendmentList
    const first = {
      id,
      ...dose,
      reason: 'Səhv doza yazılıb',
      author: { id: colleague.userId, displayName: 'Rauf Kərimov' },
      amendedAt: expect.any(String),
    }
    expect(answer.amendments).toEqual([first])
    // The same request again changes nothing.
    expect(((await (await amend(dose, id)).json()) as AmendmentList).amendments).toEqual([first])
    expect((await amend({ ...dose, newText: 'Surolan 4 damcı' }, id)).status).toBe(409)

    // Whoever read the earlier text is told, and nothing of theirs is written.
    expect((await amend({ ...dose, newText: 'Surolan 1 damcı' })).status).toBe(409)
    const again = { section: 'treatment', priorText: 'Surolan 3 damcı', newText: '' }
    expect((await amend(again)).status).toBe(200)
    expect((await amend({ section: 'diagnosis', priorText: 'Otit?', newText: 'Otitis externa' })).status).toBe(200)
    expect((await amend({ section: 'reasonForVisit', priorText: 'Qulağını qaşıyır', newText: 'Qulaq' })).status).toBe(
      200,
    )
    expect((await amend({ section: 'other', priorText: '', newText: 'Sahibi zəng edib' })).status).toBe(200)

    const visit = await visitOf(visitId)
    expect(visit.note.treatment).toBe('Surolan 5 damcı')
    expect(visit.amendments.map(({ section, priorText, newText }) => [section, priorText, newText])).toEqual([
      ['treatment', 'Surolan 5 damcı', 'Surolan 3 damcı'],
      ['treatment', 'Surolan 3 damcı', ''],
      ['diagnosis', 'Otit?', 'Otitis externa'],
      ['reasonForVisit', 'Qulağını qaşıyır', 'Qulaq'],
      ['other', '', 'Sahibi zəng edib'],
    ])
    const page = await read<PatientRecord>(`/patients/${patientId}`)
    expect(page.visits[0]).toMatchObject({ reasonForVisit: 'Qulaq', diagnosis: 'Otitis externa' })
  })

  it('CR-1: a listed diagnosis stays on the page of the patient beside what an amendment adds to it', async () => {
    const { visitId, patientId } = await drafted()
    const listed = { text: 'Otitis externa', kind: 'working', problemId: null }
    expect((await put(`/visits/${visitId}/diagnoses/${uuidv7()}`, listed)).status).toBe(200)
    await complete(visitId)
    const amend = (priorText: string, newText: string) =>
      put(`/visits/${visitId}/amendments/${uuidv7()}`, { section: 'diagnosis', priorText, newText, reason: 'Səhv' })
    const reads = async () => (await read<PatientRecord>(`/patients/${patientId}`)).visits[0]?.diagnosis
    expect((await amend('Otit?', 'Sağ qulaqda otit')).status).toBe(200)
    expect(await reads()).toBe('Otitis externa; Sağ qulaqda otit')
    expect((await amend('Sağ qulaqda otit', '')).status).toBe(200)
    expect(await reads()).toBe('Otitis externa')
  })

  it('a cancelled visit reads as gone to its diagnoses and its amendments', async () => {
    const { visitId } = await drafted()
    const path = `/visits/${visitId}/diagnoses/${uuidv7()}`
    const listed = { text: 'Otitis externa', kind: 'working', problemId: null }
    expect((await put(path, listed)).status).toBe(200)
    const { version } = await visitOf(visitId)
    const headers = { 'if-match': `"${version}"` }
    expect((await practice.request(vet, `/visits/${visitId}/cancel`, { method: 'POST', headers })).status).toBeLessThan(
      300,
    )
    expect((await put(path, listed)).status).toBe(404)
    expect((await practice.request(vet, `${path}/remove`, { method: 'POST' })).status).toBe(404)
    const other = { section: 'other', priorText: '', newText: 'x', reason: 'y' }
    expect((await put(`/visits/${visitId}/amendments/${uuidv7()}`, other)).status).toBe(404)
  })

  it('an amendment says something else, why, and leaves no visit without its reason', async () => {
    const { visitId } = await drafted()
    await complete(visitId)
    const amend = async (body: Record<string, unknown>) => {
      const answer = await put(`/visits/${visitId}/amendments/${uuidv7()}`, { reason: 'Səhv', ...body })
      return [answer.status, ((await answer.json()) as { errors?: { path: string[] }[] }).errors?.[0]?.path[0]]
    }
    expect(await amend({ section: 'reasonForVisit', priorText: 'Qulağını qaşıyır', newText: ' ' })).toEqual([
      400,
      'newText',
    ])
    expect(await amend({ section: 'other', priorText: '', newText: '' })).toEqual([400, 'newText'])
    expect(await amend({ section: 'treatment', priorText: 'Surolan 5 damcı', newText: 'Surolan 5 damcı ' })).toEqual([
      400,
      'newText',
    ])
    expect(await amend({ section: 'treatment', priorText: 'Surolan 5 damcı', newText: 'x', reason: ' ' })).toEqual([
      400,
      'reason',
    ])
    expect(
      (
        await put(`/visits/${uuidv7()}/amendments/${uuidv7()}`, {
          section: 'other',
          priorText: '',
          newText: 'x',
          reason: 'y',
        })
      ).status,
    ).toBe(404)
  })
})
