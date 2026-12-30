import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, writeFileSync, unlinkSync, rmSync } from 'node:fs'
import { MarkdownIndex, splitMarkdown } from '../search.js'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'et-search-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('Markdown headings outside fences and large paragraphs preserve source offsets', () => {
  const source = '# Menu\n~~~text\n# Code\n~~~\n## Fruit\n' + 'apple '.repeat(900)
  const chunks = splitMarkdown(source)
  assert.equal(chunks[0].content, '# Menu\n~~~text\n# Code\n~~~\n')
  assert.ok(chunks.length > 3)
  for (const chunk of chunks) {
    assert.ok(chunk.content.length <= 1500)
    assert.equal(chunk.content, source.slice(chunk.start, chunk.end))
  }
  assert.equal(chunks.map(c => c.content).join(''), source)
  assert.deepEqual(splitMarkdown('  \n'), [])
})

test('real static vectors retrieve synonyms even without lexical overlap', async t => {
  const index = await MarkdownIndex.open(folder(t))
  index.save('car')
  index.save('banana')
  const [hit] = index.search('automobile')
  assert.equal(hit.excerpt, 'car')
  assert.deepEqual(hit.ranks, { cosine: 1 })
  assert.equal(hit.score, 0.5)
  const [exact] = index.search('car')
  assert.deepEqual(exact.ranks, { bm25: 1, cosine: 1 })
  assert.equal(exact.score, 1)
})

test('Chinese glosses enable cross-language semantic search', async t => {
  const index = await MarkdownIndex.open(folder(t))
  index.save('汽车需要按时更换机油')
  index.save('我喜欢吃香蕉')
  const [hit] = index.search('automobile')
  assert.equal(hit.excerpt, '汽车需要按时更换机油')
  assert.deepEqual(hit.ranks, { cosine: 1 })
  assert.equal(index.search('轿车如何保养')[0].file, hit.file)
  assert.equal(index.search('香蕉')[0].ranks.bm25, 1)
})

test('manual edits update changed chunks, stale ids and neighboring context', async t => {
  const dir = folder(t)
  const index = await MarkdownIndex.open(dir)
  const file = index.save('# one\nA\n# two\nORANGE\n# three\nZ')
  assert.equal(index.refresh(), 3)
  assert.equal(index.refresh(), 0)
  const hit = index.search('orange')[0]
  assert.match(index.expand(hit.id).text, /A\n# two\nORANGE\n# three\nZ/)
  writeFileSync(join(dir, file), '# one\nA\n# two\nPURPLE\n# three\nZ\n')
  assert.equal(index.refresh(), 1)
  assert.throws(() => index.expand(hit.id), /重新检索/)
  const fresh = await MarkdownIndex.open(dir)
  assert.equal(fresh.search('purple')[0].file, file)
  unlinkSync(join(dir, file))
  assert.deepEqual(fresh.search('purple'), [])
})

