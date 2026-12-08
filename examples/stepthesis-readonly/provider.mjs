import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isAbsolute, relative, resolve, win32 } from 'node:path'

const maxSourceBytes = 32 * 1024
const maxAnswerBytes = 16 * 1024
const taskSeparator = '\n=== TASK ===\n'
export const providerId = 'stepthesis-readonly'
export const modelId = 'step-5'

export function readTask(preamble) {
  const index = preamble.indexOf(taskSeparator)
  const line = index === -1 ? '' : preamble.slice(index + taskSeparator.length).trim()
  if (!line.startsWith('stepthesis-read ')) {
    throw new Error('Use stepthesis-read with a JSON file and question.')
  }
  let spec
  try {
    spec = JSON.parse(line.slice('stepthesis-read '.length))
  } catch {
    throw new Error('The read-only task must contain valid JSON.')
  }
  if (
    !spec ||
    Object.keys(spec).length !== 2 ||
    typeof spec.file !== 'string' ||
    typeof spec.question !== 'string' ||
    !spec.question.trim() ||
    Buffer.byteLength(spec.question) > 2048
  ) {
    throw new Error('Supply one file and a question of at most 2048 UTF-8 bytes.')
  }
  const parts = spec.file.split('/')
  if (
    !spec.file ||
    isAbsolute(spec.file) ||
    win32.isAbsolute(spec.file) ||
    [...spec.file].some(
      (character) => ':\\'.includes(character) || character.codePointAt(0) < 32
    ) ||
    parts.some((part) => !part || part.startsWith('.') || /[ .]$/.test(part))
  ) {
    throw new Error('Use a workspace-relative path to a non-hidden file with forward slashes.')
  }
  return { file: spec.file, question: spec.question.trim() }
}

export async function readSource(cwd, file) {
  const root = await realpath(cwd)
  const candidate = resolve(root, file)
  const withinRoot = relative(root, candidate)
  if (!withinRoot || withinRoot.startsWith('..') || isAbsolute(withinRoot)) {
    throw new Error('The approved file must be inside the workspace.')
  }
  const before = await lstat(candidate)
  const actual = await realpath(candidate)
  if (!before.isFile() || before.nlink !== 1 || relative(candidate, actual) !== '') {
    throw new Error('The approved source must be a regular file without links.')
  }
  const handle = await open(candidate, 'r')
  try {
    const current = await handle.stat()
    if (
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      current.nlink !== 1 ||
      current.size > maxSourceBytes
    ) {
      throw new Error('The approved file changed or exceeds 32 KiB.')
    }
    const buffer = Buffer.alloc(maxSourceBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) {
        break
      }
      offset += bytesRead
    }
    if (offset > maxSourceBytes || buffer.subarray(0, offset).includes(0)) {
      throw new Error('The approved source must be UTF-8 text of at most 32 KiB.')
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset))
  } finally {
    await handle.close()
  }
}

function ask(python, script, task, signal) {
  const input = JSON.stringify({
    question: task.question,
    file: task.file,
    source: task.source
  })
  return new Promise((resolve, reject) => {
    const child = execFile(
      python,
      ['-X', 'utf8', script],
      { signal, windowsHide: true, encoding: 'utf8', timeout: 180_000, maxBuffer: maxAnswerBytes },
      (error, stdout) => {
        if (error || !stdout.trim()) {
          reject(new Error('Step 5 could not complete the read-only request.'))
          return
        }
        resolve(stdout.trim())
      }
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

function streamAnswer(response, answer) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const [delta, finishReason] of [
    [{ role: 'assistant' }, null],
    [{ content: answer }, null],
    [{}, 'stop']
  ]) {
    const chunk = {
      id: 'stepthesis-readonly',
      object: 'chat.completion.chunk',
      model: modelId,
      choices: [{ index: 0, delta, finish_reason: finishReason }]
    }
    response.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  response.end('data: [DONE]\n\n')
}

export async function startProvider({ python, script, onAnswer, onFailure }) {
  const token = randomBytes(32).toString('hex')
  const abort = new AbortController()
  let task
  let consumed = false
  const server = createServer(async (request, response) => {
    request.resume()
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end()
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    if (!task || consumed || abort.signal.aborted) {
      response.writeHead(409).end()
      return
    }
    consumed = true
    response.on('close', () => {
      if (!response.writableFinished) {
        abort.abort()
      }
    })
    try {
      const answer = await ask(python, script, task, abort.signal)
      if (!abort.signal.aborted) {
        onAnswer(answer)
        streamAnswer(response, answer)
      }
    } catch {
      if (!abort.signal.aborted) {
        onFailure('Step 5 could not complete the read-only request.')
        response.writeHead(502).end()
      }
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    token,
    arm(approvedTask) {
      if (task || consumed || abort.signal.aborted) {
        throw new Error('Start a fresh Step Code worker for a new read-only task.')
      }
      task = approvedTask
    },
    close() {
      abort.abort()
      server.closeAllConnections()
      server.close()
    }
  }
}
