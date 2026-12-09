import { lstat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { modelId, providerId, readSource, readTask, startProvider } from './provider.mjs'

function dispatchIn(prompt) {
  const header = prompt.split('\n=== TASK ===\n', 1)[0]
  if (header.startsWith('You are a worker started by Orca,')) {
    return header.match(/\borchestration brief --dispatch (ctx_[0-9a-f]+)\b/)?.[1]
  }
  if (header.startsWith('You are working inside Orca,')) {
    return header.match(/--dispatch-id (ctx_[0-9a-f]+)\b/)?.[1]
  }
}

export default async function (pi) {
  const python = process.env.ORCA_STEPTHESIS_PYTHON
  const script = process.env.ORCA_STEPTHESIS_ASK
  const cli = process.env.ORCA_STEPTHESIS_CLI ?? process.env.ORCA_CLI_COMMAND
  const entry = process.env.ORCA_STEPTHESIS_CLI_ENTRY
  if (
    process.platform !== 'win32' ||
    ![python, script, cli].every((value) => value && isAbsolute(value)) ||
    (entry && !isAbsolute(entry)) ||
    !(await lstat(script)).isFile()
  ) {
    throw new Error('Configure the Windows StepThesis Python, ask.py and Orca CLI paths.')
  }

  let dispatch
  let result
  let sent = false
  const orca = (args) => pi.exec(cli, entry ? [entry, ...args] : args, { timeout: 10_000 })
  const provider = await startProvider({
    python,
    script,
    onAnswer: (text) => {
      result = { outcome: 'succeeded', body: text }
    },
    onFailure: (body) => {
      result = { outcome: 'failed', body }
    }
  })
  pi.registerProvider(providerId, {
    baseUrl: provider.baseUrl,
    apiKey: provider.token,
    api: 'openai-completions',
    models: [{ id: modelId, name: 'Step 5', reasoning: false, input: ['text'], maxTokens: 4096 }]
  })

  pi.on('tool_call', () => ({ block: true, terminate: true, reason: 'Read-only task profile.' }))

  pi.on('before_agent_start', async (event, ctx) => {
    if (dispatch || sent || ctx.model?.provider !== providerId || ctx.model.id !== modelId) {
      return
    }
    const id = dispatchIn(event.prompt)
    if (!id) {
      return
    }
    const brief = await orca(['orchestration', 'brief', '--dispatch', id, '--json'])
    if (brief.code !== 0) {
      return
    }
    const { result: receipt } = JSON.parse(brief.stdout)
    if (
      receipt?.dispatchId !== id ||
      !/^task_[0-9a-f]+$/.test(receipt.taskId) ||
      typeof receipt.preamble !== 'string'
    ) {
      return
    }
    dispatch = { id, task: receipt.taskId }
    let approved
    try {
      approved = readTask(receipt.preamble)
    } catch (error) {
      result = { outcome: 'failed', body: error.message }
      return
    }
    try {
      const source = await readSource(ctx.cwd, approved.file)
      provider.arm({ ...approved, source })
    } catch {
      result = {
        outcome: 'failed',
        body: 'Could not read the approved workspace file as regular UTF-8 text (32 KiB maximum).'
      }
    }
  })

  pi.on('agent_end', async (event) => {
    if (!dispatch || !result || sent) {
      return
    }
    if (result.outcome === 'succeeded') {
      const answer = event.messages
        .findLast((message) => message.role === 'assistant')
        ?.content.filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
        .trim()
      if (answer?.replaceAll('\r\n', '\n') !== result.body.replaceAll('\r\n', '\n')) {
        return
      }
    }
    sent = true
    provider.close()
    const report = await orca([
      'orchestration',
      'send',
      '--type',
      'worker_done',
      '--subject',
      'Step 5 read-only task',
      `--body=${result.body}`,
      '--task-id',
      dispatch.task,
      '--dispatch-id',
      dispatch.id,
      '--outcome',
      result.outcome,
      '--json'
    ])
    if (report.code !== 0) {
      throw new Error('Orca did not accept the Step 5 worker receipt.')
    }
  })

  pi.on('session_shutdown', () => provider.close())
}
