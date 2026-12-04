// The daily `data history` run failed with "Transaction already closed" (2026-11-29, 12-03, 12-04): Prisma closes an
// interactive transaction after 5 s unless a timeout is given, and the refresh updates every live tracked job.
import { LIFECYCLE_TRANSACTION_TIMEOUT_MS, observeJobLifecycle, type LifecycleDb } from '../../lib/history/lifecycle'

describe('observeJobLifecycle write transaction', () => {
  it('runs the three writes in one transaction with a timeout well past Prisma\'s 5 s default', async () => {
    const executed: string[] = []
    const tx = { $executeRawUnsafe: jest.fn(async (sql: string) => (executed.push(sql), 0)) }
    const $transaction = jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx))
    const db = {
      $queryRawUnsafe: jest.fn(async () => [{}]),
      $executeRawUnsafe: jest.fn(),
      $transaction,
    } as unknown as LifecycleDb

    await observeJobLifecycle(db, { apply: true })

    expect($transaction).toHaveBeenCalledTimes(1)
    const options = $transaction.mock.calls[0][1] as { timeout?: number } | undefined
    expect(options?.timeout).toBe(LIFECYCLE_TRANSACTION_TIMEOUT_MS)
    expect(LIFECYCLE_TRANSACTION_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000)
    expect(executed).toHaveLength(3)
    expect(executed[0]).toMatch(/^INSERT INTO "JobLifecycle"/)
  })

  it('a dry run opens no transaction', async () => {
    const $transaction = jest.fn()
    const db = { $queryRawUnsafe: jest.fn(async () => [{}]), $executeRawUnsafe: jest.fn(), $transaction } as unknown as LifecycleDb
    await observeJobLifecycle(db, { apply: false })
    expect($transaction).not.toHaveBeenCalled()
  })
})
