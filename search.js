import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { StaticModel, similarity } from 'mini-semantic-search'
import dictionary from 'cedict-json'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const glosses = new Map()
for (const { simplified, traditional, english } of dictionary) {
  const gloss = english.filter(s => !/^(surname|variant of|see |abbr\.|CL:)/i.test(s))
    .slice(0, 2).join(' ').replace(/\([^)]*\)/g, '').trim()
  if (gloss) {
    glosses.set(simplified, gloss)
    glosses.set(traditional, gloss)
  }
}

const ignored = new Set('的 了 在 是 我 你 和 有 到 为 来 吗 这 那 什么 怎么 如何 我的 请 记得 之前 还 之前的 关于 the is a an to do what how my'.split(' '))

function tokenize(text) {
  const terms = []
  for (const { segment, isWordLike } of segmenter.segment(text.normalize('NFKC').toLowerCase())) {
    if (isWordLike && !ignored.has(segment)) terms.push(segment)
  }
  return terms
}

function embedding(model, terms) {
  const words = terms.map(word => glosses.get(word) ?? word).join(' ').replace(/[^\w\s]/g, ' ')
  return /[a-z]/i.test(words) ? model.embed(words) : null
}

function hash(text) {
  return createHash('sha256').update(text).digest('hex')
}

export function splitMarkdown(text) {
  const chunks = []
  let start = 0
  let fence
  function cut(end) {
    while (start < end) {
      let stop = Math.min(start + 1500, end)
      if (stop < end) {
        const paragraph = text.lastIndexOf('\n\n', stop - 2)
        const line = text.lastIndexOf('\n', stop - 1)
        if (paragraph > start + 500) stop = paragraph + 2
        else if (line > start + 500) stop = line + 1
        else if (/[\uD800-\uDBFF]/.test(text[stop - 1])) stop--
      }
      const content = text.slice(start, stop)
      if (content.trim()) chunks.push({ start, end: stop, content })
      start = stop
    }
  }
  for (const line of text.matchAll(/^.*$/gm)) {
    const marker = line[0].match(/^ {0,3}(\x60{3,}|~{3,})(.*)$/)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined
    } else if (marker) fence = marker[1]
    else if (/^ {0,3}#{1,6}\s/.test(line[0])) cut(line.index)
  }
  cut(text.length)
  return chunks
}

function indexChunk(model, file, chunk) {
  const terms = tokenize(chunk.content)
  const freq = new Map()
  for (const term of terms) freq.set(term, (freq.get(term) ?? 0) + 1)
  return {
    ...chunk, file, id: hash(JSON.stringify([file, chunk.start, chunk.content])).slice(0, 24),
    freq, length: terms.length, vector: embedding(model, terms),
  }
}

function rank(model, rows, query) {
  if (!rows.length) return []
  const terms = tokenize(query)
  const vector = embedding(model, terms)
  const mean = rows.reduce((sum, r) => sum + r.length, 0) / rows.length || 1
  const idf = new Map()
  for (const term of new Set(terms)) {
    const n = rows.filter(r => r.freq.has(term)).length
    idf.set(term, Math.log(1 + (rows.length - n + 0.5) / (n + 0.5)))
  }
  const candidates = rows.map(row => {
    let bm25 = 0
    for (const [term, weight] of idf) {
      const f = row.freq.get(term) ?? 0
      bm25 += weight * 2.2 * f / (f + 1.2 * (0.25 + 0.75 * row.length / mean))
    }
    return {
      row, bm25, cosine: vector && row.vector ? similarity(vector, row.vector) : 0,
      score: 0, ranks: {},
    }
  })
  for (const [key, threshold] of [['bm25', 0], ['cosine', 0.26]]) {
    const hits = candidates.filter(item => item[key] > threshold)
    hits.sort((a, b) => b[key] - a[key]).slice(0, 20).forEach((item, i) => {
      item.score += 1 / (61 + i)
      item.ranks[key] = i + 1
    })
  }
  return candidates.filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || b.bm25 - a.bm25)
    .slice(0, 5)
    .map(({ row, ranks, score }) => ({
      id: row.id, file: row.file, excerpt: row.content.trim().slice(0, 320), ranks, score: score * 30.5,
    }))
}

export class MarkdownIndex {
  #files = new Map()

  static async open(directory) {
    return new MarkdownIndex(directory, await StaticModel.load())
  }

  constructor(directory, model) {
    this.directory = directory
    this.model = model
    mkdirSync(directory, { recursive: true })
  }

  save(text) {
    const file = new Date().toISOString().slice(0, 10) + '-' + randomUUID() + '.md'
    writeFileSync(join(this.directory, file), text + '\n', { flag: 'wx', mode: 0o600 })
    return file
  }

  refresh() {
    const next = new Map()
    let changed = 0
    for (const file of readdirSync(this.directory, { withFileTypes: true })) {
      if (!file.isFile() || !/\.md$/i.test(file.name)) continue
      const text = readFileSync(join(this.directory, file.name), 'utf8').replace(/\r\n?/g, '\n')
      const old = this.#files.get(file.name)
      if (old?.text === text) {
        next.set(file.name, old)
        continue
      }
      const reused = new Map(old?.chunks.map(chunk => [chunk.start, chunk]))
      const chunks = splitMarkdown(text).map(chunk => {
        const previous = reused.get(chunk.start)
        if (previous?.content === chunk.content) return previous
        changed++
        return indexChunk(this.model, file.name, chunk)
      })
      next.set(file.name, { text, chunks })
    }
    this.#files = next
    return changed
  }

  search(query) {
    this.refresh()
    const rows = Array.from(this.#files.values()).flatMap(doc => doc.chunks)
    return rank(this.model, rows, query)
  }

  expand(id) {
    this.refresh()
    for (const { text, chunks } of this.#files.values()) {
      const hit = chunks.find(chunk => chunk.id === id)
      if (!hit) continue
      const start = Math.max(0, hit.start - 500)
      const end = Math.min(text.length, hit.end + 500)
      return { id, file: hit.file, start, end, text: text.slice(start, end) }
    }
    throw Error('该片段不存在或内容已变更，请重新检索。')
  }
}

