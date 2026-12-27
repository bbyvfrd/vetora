import type { ClientRecord, PatientProblem, PatientRecord } from '@vetora/contracts'

/** A patient's page as the API answers it (spec #83), for the DOM tests. Only the tests import this file. */

const leyla = { id: '019a3f00-0000-7000-8000-00000000a1fa', displayName: 'Leyla Həsənova' }

export const aysel = {
  id: '019a3f00-0000-7000-8000-00000000c1e1',
  firstName: 'Aysel',
  lastName: 'Məmmədova',
  patronymic: null,
  phone: '0501234567',
}

const dog = { az: 'İt', ru: 'Собака', en: 'Dog' }
export const dogId = '019a3f00-0000-7000-8000-00000000d001'

/** Otitis, opened at a visit in October and still there. */
export const otitis: PatientProblem = {
  id: '019a3f00-0000-7000-8000-000000000b01',
  version: 3,
  title: 'Otit',
  note: 'Sol qulaq',
  status: 'active',
  openedAt: '2026-10-05T06:00:00.000Z',
  resolvedAt: null,
  openedAtVisitId: null,
  resolvedAtVisitId: null,
}

/** Reks, a dog of Aysel's since September and of Tural's before, seen twice and losing weight. */
export const recordOf = (more: Partial<PatientRecord> = {}): PatientRecord => ({
  id: '019a3f00-0000-7000-8000-0000000000e1',
  version: 4,
  name: 'Reks',
  speciesId: dogId,
  species: dog,
  breedId: null,
  breed: null,
  sex: 'male',
  isNeutered: false,
  birthDate: '2020-05-14',
  birthDateIsEstimate: true,
  colour: 'qara',
  microchipNumber: '031000000000123',
  passportNumber: null,
  notes: null,
  lifeStatus: 'alive',
  deceasedOn: null,
  owner: { ...aysel, from: '2026-09-01', balance: { amountMinor: 5800, currency: 'AZN' } },
  earlierOwners: [
    {
      id: '019a3f00-0000-7000-8000-00000000c1e2',
      firstName: 'Tural',
      lastName: 'Əliyev',
      patronymic: null,
      from: '2021-02-03',
      to: '2026-09-01',
    },
  ],
  alerts: [],
  problems: [otitis],
  weights: [
    { id: '019a3f00-0000-7000-8000-000000000c01', kg: 13.1, occurredAt: '2026-10-05T06:00:00.000Z' },
    { id: '019a3f00-0000-7000-8000-000000000c02', kg: 12.4, occurredAt: '2026-10-20T06:00:00.000Z' },
  ],
  visits: [
    {
      id: '019a3f00-0000-7000-8000-0000000000f2',
      status: 'draft',
      startedAt: '2026-10-20T06:00:00.000Z',
      veterinarian: leyla,
      reasonForVisit: '',
      diagnosis: '',
    },
    {
      id: '019a3f00-0000-7000-8000-0000000000f1',
      status: 'finalised',
      startedAt: '2026-10-05T06:00:00.000Z',
      veterinarian: leyla,
      reasonForVisit: 'Qulağını qaşıyır',
      diagnosis: 'Otitis externa',
    },
  ],
  appointments: [
    {
      id: '019a3f00-0000-7000-8000-000000000f01',
      status: 'confirmed',
      startsAt: '2026-11-02T06:00:00.000Z',
      type: { az: 'Peyvənd', ru: 'Вакцинация', en: 'Vaccination' },
      veterinarian: leyla,
    },
  ],
  ...more,
})

/** Aysel as she is registered, with Reks and a cat that died. */
export const clientOf = (more: Partial<ClientRecord> = {}): ClientRecord => ({
  ...aysel,
  version: 2,
  preferredLanguage: 'az',
  patients: [
    {
      id: recordOf().id,
      name: 'Reks',
      speciesId: dogId,
      species: dog,
      breedId: null,
      sex: 'male',
      lifeStatus: 'alive',
    },
    {
      id: '019a3f00-0000-7000-8000-0000000000e9',
      name: 'Məstan',
      speciesId: '019a3f00-0000-7000-8000-00000000d002',
      species: { az: 'Pişik', ru: 'Кошка', en: 'Cat' },
      breedId: null,
      sex: 'female',
      lifeStatus: 'deceased',
    },
  ],
  ...more,
})
