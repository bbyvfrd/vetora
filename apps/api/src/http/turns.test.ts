import { expect, it } from 'vitest'
import { turns } from './turns.js'

it('runs at most so many at once, the rest in the order they came, one that fails letting the next one in', async () => {
  const inTurn = turns(2)
  const started: number[] = []
  const finish: (() => void)[] = []
  const runs = [0, 1, 2, 3].map((n) =>
    inTurn(async () => {
      started.push(n)
      await new Promise<void>((resolve) => {
        finish[n] = resolve
      })
      if (n === 0) throw new Error('failed')
    }).catch(() => 'failed'),
  )
  await new Promise(setImmediate)
  expect(started).toEqual([0, 1])
  finish[0]?.()
  await runs[0]
  await new Promise(setImmediate)
  expect(started).toEqual([0, 1, 2])
  finish[1]?.()
  finish[2]?.()
  await Promise.all([runs[1], runs[2]])
  await new Promise(setImmediate)
  expect(started).toEqual([0, 1, 2, 3])
  finish[3]?.()
  await runs[3]
  // Both places are free again.
  let ran = 0
  const again = async () => {
    ran += 1
  }
  await Promise.all([inTurn(again), inTurn(again)])
  expect(ran).toBe(2)
})
