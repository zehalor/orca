import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { closeTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'

export async function cleanupTranscriptTestResources(
  closers: (() => Promise<void>)[],
  roots: string[]
): Promise<void> {
  const steps = closers.splice(0)
  for (const root of roots.splice(0)) {
    steps.push(
      () => closeTestAgentSessionDatabase(join(root, 'state')),
      () => rm(root, { recursive: true, force: true })
    )
  }

  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length === 1) {
    throw errors[0]
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Failed to clean up transcript test resources')
  }
}
