import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'

async function fixture(dir) {
  const tools = new Map()
  const events = new Map()
  let context, section
  await apply({
    profileContext: { dir },
    tools: { register: tool => tools.set(tool.name, tool) },
    systemPrompt: { section: spec => { section = spec }, context: spec => { context = spec } },
    on: (name, handler) => events.set(name, handler),
  })
  const send = async (session, content, principal = 'owner', kind = 'accept') => {
    const message = { content, source: { kind: 'user', principal: { kind: principal } } }
    await events.get('agent/pre-step')({
      agent: { session }, messages: [message], turn: 1, signal: new AbortController().signal,
    }, async () => ({ kind }))
    return context.text({ session })
  }
  const run = (session, tool, args) => tools.get('memsearch_' + tool).execute(args, { agent: { session } })
  assert.equal(context.required, true)
  assert.match(section.text, /memsearch_expand/)
  return { send, run, events }
}

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'et-index-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('same profile shares across workspaces, disposes and restores Markdown', async t => {
  const dir = directory(t)
  const { send, run, events } = await fixture(dir)
  const a = { header: { id: 'a', workspace: 'first' } }
  const b = { header: { id: 'b', workspace: 'second', agentPreset: 'chat' } }
  assert.match(await send(a, '记住：汽车需要按时更换机油'), /已保存/)
  assert.match(await send(b, '轿车如何保养'), /更换机油/)
  const { hits } = await run(b, 'search', { query: 'automobile' })
  assert.match((await run(b, 'expand', { id: hits[0].id })).text, /更换机油/)
  events.get('session/event')(b, { type: 'turn/end' })
  await assert.rejects(run(b, 'search', { query: '汽车' }))
  events.get('dispose')()
  assert.equal(await send(a, '记住：不再写入'), '')
  await assert.rejects(run(a, 'search', { query: '汽车' }))
  assert.equal(readdirSync(join(dir, 'et-memsearch')).length, 1)
  const restored = await fixture(dir)
  assert.match(await restored.send(a, '汽车'), /更换机油/)
})

test('other participants, delegated sessions, sensitive input and opt-outs do not persist', async t => {
  const dir = directory(t)
  const { send, run } = await fixture(dir)
  const session = { header: { id: 'a' } }
  assert.equal(await send(session, '记住：上游拒绝本次输入', 'owner', 'reject'), '')
  assert.equal(await send(session, '记住：来宾内容', 'guest'), '')
  assert.equal(await send({ header: { delegationDepth: 1 } }, '记住：代理内容'), '')
  assert.match(await send(session, '记住：密码是123'), /未完成/)
  assert.equal(await send(session, '请不要搜索我的笔记'), '')
  await assert.rejects(run(session, 'search', { query: '汽车' }))
  assert.deepEqual(readdirSync(join(dir, 'et-memsearch')), [])
})
