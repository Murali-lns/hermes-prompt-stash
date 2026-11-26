// Simulated checks for desktop/plugin.js: the real plugin file runs under Node with a
// stubbed @hermes/plugin-sdk and a jsdom document. Run: node --test tests/
// jsdom is a dev dependency (npm install), or point JSDOM_FROM at a folder whose node_modules has jsdom.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { test, beforeEach } from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const req = createRequire(process.env.JSDOM_FROM ? join(process.env.JSDOM_FROM, 'x.js') : import.meta.url)
const { JSDOM } = req('jsdom')

// ── stubs ───────────────────────────────────────────────────────────────────
const state = { draft: '', notes: [], registered: [], storage: new Map(), setDraftOk: true, ghost: false, addrs: [], clip: [] }
const atom = v => {
  let cur = v
  return { get: () => cur, set: n => { cur = n } }
}
globalThis.__sdk = {
  atom,
  Codicon: p => ({ t: 'Codicon', p }),
  COMPOSER_AREAS: { actions: 'composer.actions' },
  KEYBINDS_AREA: 'keybinds',
  PALETTE_AREA: 'palette',
  useValue: a => a.get(),
  host: {
    notify: n => state.notes.push(n),
    state: { focusedStoredSessionId: { get: () => 'stored-1' }, focusedSessionId: { get: () => 'rt-1' } },
    composer: {
      getDraft: async a => {
        state.addrs.push(['get', a])
        return state.draft
      },
      setDraft: async (a, t) => {
        state.addrs.push(['set', a])
        if (!state.setDraftOk) return false
        if (state.ghost) return true // a hidden composer claimed the write
        state.draft = t
        return true
      },
      focus: () => {}
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), 'pstash-'))
writeFileSync(join(dir, 'sdk.mjs'), Object.keys(globalThis.__sdk).map(k => `export const ${k} = globalThis.__sdk.${k}`).join('\n'))
writeFileSync(join(dir, 'jsx.mjs'), 'export const jsx = (t, p) => ({ t, p }); export const jsxs = jsx')
const src = readFileSync(join(here, '..', 'desktop', 'plugin.js'), 'utf8')
  .replace("from '@hermes/plugin-sdk'", "from './sdk.mjs'")
  .replace("from 'react/jsx-runtime'", "from './jsx.mjs'")
assert.ok(src.includes("from './sdk.mjs'") && src.includes("from './jsx.mjs'"), 'import rewrite failed')

let n = 0
async function fresh(stored) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
  globalThis.document = dom.window.document
  globalThis.window = dom.window
  state.draft = ''
  state.notes = []
  state.registered = []
  state.setDraftOk = true
  state.ghost = false
  state.addrs = []
  state.clip = []
  state.storage = new Map(stored ? [['entries-v1', stored]] : [])
  const file = join(dir, `plugin-${n++}.mjs`)
  writeFileSync(file, src)
  const mod = (await import(pathToFileURL(file).href)).default
  const ctx = {
    register: c => state.registered.push(c),
    storage: { get: (k, d) => (state.storage.has(k) ? state.storage.get(k) : d), set: (k, v) => state.storage.set(k, v) },
    onDispose: () => {},
    os: { writeClipboard: async t => (state.clip.push(t), true) }
  }
  mod.register(ctx)
  const key = state.registered.find(c => c.area === 'keybinds').data
  const press = async () => {
    key.run()
    await new Promise(r => setTimeout(r, 200))
  }
  const badge = state.registered.find(c => c.area === 'composer.actions')
  return { key, press, badge, entries: () => state.storage.get('entries-v1') || [] }
}
const tick = () => new Promise(r => setTimeout(r, 90))
const keydown = (key, opts = {}) =>
  document.querySelector('.pstash-box').dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, ...opts }))

test('Ctrl+S is the rebindable default and the badge is a composer action', async () => {
  const p = await fresh()
  assert.deepEqual(p.key.defaults, ['mod+s'])
  assert.ok(p.badge && typeof p.badge.render === 'function')
})

test('Ctrl+S with text stashes it, clears the box, and Undo puts it back', async () => {
  const p = await fresh()
  state.draft = 'refactor the parser'
  await p.press()
  assert.equal(state.draft, '')
  assert.equal(p.entries().length, 1)
  assert.equal(p.entries()[0].text, 'refactor the parser')
  const note = state.notes.at(-1)
  assert.equal(note.kind, 'success')
  note.action.onClick()
  await tick()
  await tick()
  assert.equal(state.draft, 'refactor the parser')
  assert.equal(p.entries().length, 0)
})

test('Ctrl+S on an empty box with one entry restores it directly', async () => {
  const p = await fresh([{ id: 'a', text: 'only one', at: 1 }])
  await p.press()
  assert.equal(state.draft, 'only one')
  assert.equal(p.entries().length, 0)
  assert.equal(document.querySelector('.pstash-overlay'), null)
})

test('Ctrl+S on an empty box with several entries opens the picker; Enter restores the newest', async () => {
  const p = await fresh([
    { id: 'new', text: 'newest', at: 2 },
    { id: 'old', text: 'older', at: 1 }
  ])
  await p.press()
  assert.ok(document.querySelector('.pstash-overlay'), 'picker opened')
  assert.equal(document.querySelectorAll('.pstash-row').length, 2)
  keydown('Enter')
  await tick()
  await tick()
  assert.equal(document.querySelector('.pstash-overlay'), null)
  assert.equal(state.draft, 'newest')
  assert.deepEqual(p.entries().map(e => e.id), ['old'])
})

test('Picker: ArrowDown + Ctrl+Backspace deletes that entry; Esc closes', async () => {
  const p = await fresh([
    { id: 'a', text: 'one', at: 3 },
    { id: 'b', text: 'two', at: 2 },
    { id: 'c', text: 'three', at: 1 }
  ])
  await p.press()
  keydown('ArrowDown')
  keydown('Backspace', { ctrlKey: true })
  assert.deepEqual(p.entries().map(e => e.id), ['a', 'c'])
  keydown('Escape')
  assert.equal(document.querySelector('.pstash-overlay'), null)
  assert.equal(state.draft, '', 'nothing restored')
})

test('Restoring into a box that already has text appends a paragraph', async () => {
  const p = await fresh([
    { id: 'a', text: 'stashed', at: 2 },
    { id: 'b', text: 'other', at: 1 }
  ])
  await p.press()
  state.draft = 'typed meanwhile'
  keydown('Enter')
  await tick()
  await tick()
  assert.equal(state.draft, 'typed meanwhile\n\nstashed')
})

test('A failed restore keeps the entry, says why, and copies it to the clipboard', async () => {
  const p = await fresh([{ id: 'a', text: 'keep me', at: 1 }])
  state.setDraftOk = false
  await p.press()
  assert.equal(p.entries().length, 1)
  assert.equal(state.notes.at(-1).kind, 'error')
  assert.deepEqual(state.clip, ['keep me'])
})

test('A restore that a hidden composer swallows is detected and the entry is kept', async () => {
  const p = await fresh([{ id: 'a', text: 'do not lose me', at: 1 }])
  state.ghost = true
  await p.press()
  assert.equal(p.entries().length, 1, 'entry not consumed')
  assert.equal(state.notes.at(-1).kind, 'error')
})

test('Reads and writes address the focused session, not the bus-active composer', async () => {
  const p = await fresh()
  state.draft = 'hello'
  await p.press()
  assert.ok(state.addrs.length > 0)
  assert.ok(state.addrs.every(([, a]) => a === 'stored-1'), JSON.stringify(state.addrs))
})

test('Stash holds at most 20 entries and reports the dropped one', async () => {
  const p = await fresh()
  for (let i = 0; i < 21; i++) {
    state.draft = `prompt ${i}`
    await p.press()
  }
  assert.equal(p.entries().length, 20)
  assert.equal(p.entries()[0].text, 'prompt 20')
  assert.ok(state.notes.at(-1).detail, 'eviction mentioned')
})

test('Empty box and empty stash only explains; junk in storage is ignored', async () => {
  const p = await fresh([{ nope: 1 }, { id: 'x', text: '   ', at: 1 }])
  assert.equal(p.entries().length, 2, 'storage untouched until a write')
  await p.press()
  assert.equal(state.notes.at(-1).kind, 'info')
  assert.equal(document.querySelector('.pstash-overlay'), null)
})

test('Whitespace-only text is not stashed', async () => {
  const p = await fresh()
  state.draft = '   \n  '
  await p.press()
  assert.equal(p.entries().length, 0)
})
