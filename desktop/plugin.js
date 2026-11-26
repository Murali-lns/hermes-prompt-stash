/**
 * prompt-stash ("Stash"): T3 Code-style prompt stash for Hermes Desktop.
 *
 *   Ctrl/Cmd+S with text in the composer  -> stash it, clear the composer, toast with Undo.
 *   Ctrl/Cmd+S with an empty composer      -> restore the only entry, or open the stash picker.
 *   Picker: Up/Down move, Enter restore, Ctrl/Cmd+Backspace or Delete removes, Esc closes.
 *   A bookmark badge with the count sits beside the send button; click it to open the picker.
 *
 * Restoring takes the entry out of the stash (a queue, not a library). Restored text is
 * appended as a new paragraph when the composer already holds text.
 *
 * SDK-only: host.composer.getDraft / setDraft / focus, host.state focus atoms, ctx.storage,
 * ctx.os.writeClipboard (only as a fallback when a restore cannot be shown).
 * No network, no shell, no gateway calls, no telemetry. Entries stay in this plugin's
 * own storage on this machine.
 */

import { atom, Codicon, COMPOSER_AREAS, host, KEYBINDS_AREA, PALETTE_AREA, useValue } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'prompt-stash'
const KEY = 'entries-v1'
const MAX_ENTRIES = 20
const MAX_CHARS = 120_000

let CTX = null
const $entries = atom([])

// ── store ───────────────────────────────────────────────────────────────────

const uid = () => globalThis.crypto?.randomUUID?.() || `s-${Date.now()}-${Math.random().toString(16).slice(2)}`

function valid(e) {
  return e && typeof e.id === 'string' && typeof e.text === 'string' && e.text.trim() && Number.isFinite(e.at)
}

function load() {
  let raw = []
  try {
    raw = CTX?.storage?.get?.(KEY, []) ?? []
  } catch {
    raw = []
  }
  $entries.set(Array.isArray(raw) ? raw.filter(valid).slice(0, MAX_ENTRIES) : [])
}

function save(list) {
  $entries.set(list)
  try {
    CTX?.storage?.set?.(KEY, list)
  } catch {
    host.notify({ kind: 'warning', message: 'Stash could not be saved to disk; it will last until the app closes.' })
  }
}

function push(text) {
  const entry = { id: uid(), text: text.slice(0, MAX_CHARS), at: Date.now() }
  const next = [entry, ...$entries.get()]
  const evicted = next.length > MAX_ENTRIES ? next.pop() : null
  save(next)
  return { entry, evicted }
}

function take(id) {
  const list = $entries.get()
  const entry = list.find(e => e.id === id) || null
  if (entry) save(list.filter(e => e.id !== id))
  return entry
}

function remove(id) {
  save($entries.get().filter(e => e.id !== id))
}

// ── composer actions ────────────────────────────────────────────────────────
//
// Address the composer of the FOCUSED session (tile-aware), not the bus's "active"
// composer: with tabs/tiles open, "active" can be a hidden keep-alive composer, so a
// write lands where the user cannot see it. Every write is read back before the
// stash is changed, so an entry is never consumed by a restore that did not show up.

function address() {
  const stored = host.state?.focusedStoredSessionId?.get?.()
  const live = host.state?.focusedSessionId?.get?.()
  return stored || live || 'new'
}

async function readDraft(addr) {
  try {
    const text = await host.composer.getDraft(addr)
    if (typeof text === 'string') return text
    const active = await host.composer.getDraft(null)
    return typeof active === 'string' ? active : ''
  } catch {
    return ''
  }
}

const norm = t => String(t || '').replace(/[\s\u200b\u00a0]+/g, ' ').trim()
const settle = () => new Promise(r => setTimeout(r, 60))

async function writeDraft(addr, text) {
  let ok = await host.composer.setDraft(addr, text).catch(() => false)
  if (!ok && addr !== null) ok = await host.composer.setDraft(null, text).catch(() => false)
  return ok
}

async function putBack(text) {
  const addr = address()
  const before = await readDraft(addr)
  const want = before.trim() ? `${before.replace(/\s+$/, '')}\n\n${text}` : text
  if (!(await writeDraft(addr, want))) return false
  await settle()
  const after = norm(await readDraft(addr))
  const ok = after.includes(norm(text).slice(0, 200))
  if (ok) host.composer.focus?.(addr)
  return ok
}

async function restore(id) {
  const entry = $entries.get().find(e => e.id === id)
  if (!entry) return false
  const ok = await putBack(entry.text)
  if (!ok) {
    const copied = await CTX?.os?.writeClipboard?.(entry.text).catch?.(() => false)
    host.notify({
      kind: 'error',
      message: 'Could not put the prompt back into the message box, so it stays in the stash.',
      detail: copied ? 'It was also copied to the clipboard: click the message box and paste.' : 'Click the message box of a chat and try again.'
    })
    return false
  }
  take(id)
  pulse()
  return true
}

async function stashOrOpen() {
  if (pickerEl) {
    closePicker()
    return
  }
  const addr = address()
  const text = await readDraft(addr)
  if (text.trim()) {
    const { entry, evicted } = push(text)
    await writeDraft(addr, '')
    await settle()
    const cleared = !norm(await readDraft(addr))
    pulse()
    host.notify({
      kind: 'success',
      message: cleared ? 'Prompt stashed' : 'Prompt stashed (the message box could not be cleared)',
      detail: evicted ? 'Stash was full, so the oldest entry was dropped.' : undefined,
      action: {
        label: 'Undo',
        onClick: () => {
          if ($entries.get().some(e => e.id === entry.id)) void restore(entry.id)
        }
      }
    })
    return
  }
  const list = $entries.get()
  if (!list.length) {
    host.notify({ kind: 'info', message: 'Stash is empty. Type a prompt and press Ctrl+S to stash it.' })
  } else if (list.length === 1) {
    await restore(list[0].id)
  } else {
    openPicker()
  }
}

// ── picker (plain DOM, owned by this plugin) ────────────────────────────────

let pickerEl = null
const $pulse = atom(0)
function pulse() {
  $pulse.set($pulse.get() + 1)
}

function closePicker() {
  pickerEl?.remove()
  pickerEl = null
}

function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

function openPicker() {
  if (pickerEl) return
  ensureStyle()
  const root = document.createElement('div')
  root.className = 'pstash-overlay'
  const box = document.createElement('div')
  box.className = 'pstash-box'
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', 'Stashed prompts')
  box.tabIndex = -1
  const head = document.createElement('div')
  head.className = 'pstash-head'
  head.textContent = 'Stashed prompts'
  const list = document.createElement('div')
  list.className = 'pstash-list'
  list.setAttribute('role', 'listbox')
  const foot = document.createElement('div')
  foot.className = 'pstash-foot'
  for (const t of ['↑↓ move', 'Enter restore', 'Ctrl+⌫ delete', 'Esc close']) {
    const s = document.createElement('span')
    s.textContent = t
    foot.appendChild(s)
  }
  box.append(head, list, foot)
  root.appendChild(box)
  document.body.appendChild(root)
  pickerEl = root

  let sel = 0
  const render = () => {
    const entries = $entries.get()
    if (!entries.length) return closePicker()
    sel = Math.max(0, Math.min(sel, entries.length - 1))
    list.textContent = ''
    entries.forEach((e, i) => {
      const row = document.createElement('div')
      row.className = 'pstash-row' + (i === sel ? ' is-sel' : '')
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === sel))
      const text = document.createElement('span')
      text.className = 'pstash-text'
      const lines = e.text.trim().split('\n')
      text.textContent = lines[0].slice(0, 200) + (lines.length > 1 ? `  (+${lines.length - 1} lines)` : '')
      const when = document.createElement('span')
      when.className = 'pstash-when'
      when.textContent = ago(e.at)
      const del = document.createElement('button')
      del.className = 'pstash-del'
      del.title = 'Delete'
      del.setAttribute('aria-label', 'Delete stashed prompt')
      del.textContent = '✕'
      del.addEventListener('mousedown', ev => {
        ev.preventDefault()
        ev.stopPropagation()
        remove(e.id)
        render()
      })
      row.append(text, when, del)
      row.addEventListener('mousemove', () => {
        if (sel !== i) {
          sel = i
          render()
        }
      })
      row.addEventListener('mousedown', ev => {
        ev.preventDefault()
        closePicker()
        void restore(e.id)
      })
      list.appendChild(row)
    })
    list.children[sel]?.scrollIntoView?.({ block: 'nearest' })
  }

  box.addEventListener('keydown', ev => {
    ev.stopPropagation()
    const entries = $entries.get()
    if (ev.key === 'Escape') {
      ev.preventDefault()
      closePicker()
      host.composer.focus?.(null)
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      sel = Math.min(sel + 1, entries.length - 1)
      render()
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      sel = Math.max(sel - 1, 0)
      render()
    } else if (ev.key === 'Enter') {
      ev.preventDefault()
      const e = entries[sel]
      closePicker()
      if (e) void restore(e.id)
    } else if (ev.key === 'Delete' || (ev.key === 'Backspace' && (ev.ctrlKey || ev.metaKey))) {
      ev.preventDefault()
      const e = entries[sel]
      if (e) remove(e.id)
      render()
    } else if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 's') {
      ev.preventDefault()
      closePicker()
    }
  })
  root.addEventListener('mousedown', ev => {
    if (ev.target === root) closePicker()
  })

  render()
  box.focus()
}

// ── badge beside the send button ────────────────────────────────────────────

function StashBadge() {
  const count = useValue($entries).length
  const beat = useValue($pulse)
  if (!count) return null
  return jsxs('button', {
    type: 'button',
    key: `b${beat}`,
    className: 'pstash-badge' + (beat ? ' pstash-pulse' : ''),
    title: `${count} stashed prompt${count === 1 ? '' : 's'} (Ctrl+S on an empty box)`,
    'aria-label': `Open stash, ${count} saved`,
    onClick: () => (count === 1 ? void restore($entries.get()[0].id) : openPicker()),
    children: [jsx(Codicon, { name: 'bookmark' }), jsx('span', { children: count })]
  })
}

// ── styles (theme variables only) ───────────────────────────────────────────

const STYLE = `
.pstash-badge { display:inline-flex; align-items:center; gap:4px; height:28px; padding:0 8px; border-radius:999px; cursor:pointer;
  border:1px solid var(--ui-stroke-secondary); background:transparent; color:var(--ui-text-secondary); font:inherit; font-size:0.75rem; }
.pstash-pulse { animation:pstash-pop 420ms cubic-bezier(.2,0,0,1); }
@keyframes pstash-pop { 0% { transform:scale(1); } 35% { transform:scale(1.18); border-color:var(--ui-accent, currentColor); } 100% { transform:scale(1); } }
@media (prefers-reduced-motion: reduce) { .pstash-pulse { animation:none; } }
.pstash-badge:hover { color:var(--ui-text-primary); background:var(--ui-control-hover-background); }
.pstash-overlay { position:fixed; inset:0; z-index:2147483000; background:rgb(0 0 0 / .4); display:flex; justify-content:center; align-items:flex-end; padding-bottom:18vh; }
.pstash-box { width:min(620px, 92vw); border-radius:14px; overflow:hidden; outline:none; border:1px solid var(--ui-stroke-secondary);
  background:var(--ui-bg-elevated, var(--ui-bg-card)); color:var(--ui-text-primary); box-shadow:0 24px 64px -20px rgb(0 0 0 / .7); font-size:0.85rem; }
.pstash-head { padding:10px 14px; font-size:0.7rem; letter-spacing:.08em; text-transform:uppercase; color:var(--ui-text-quaternary);
  border-bottom:1px solid var(--ui-stroke-tertiary); }
.pstash-list { max-height:min(360px, 50vh); overflow-y:auto; padding:6px; }
.pstash-row { display:flex; align-items:center; gap:10px; padding:8px 10px; border-radius:8px; cursor:pointer; }
.pstash-row.is-sel { background:var(--ui-row-active-background); }
.pstash-text { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pstash-when { flex:0 0 auto; font-size:0.72rem; color:var(--ui-text-quaternary); }
.pstash-del { flex:0 0 auto; visibility:hidden; width:24px; height:24px; border-radius:6px; border:0; background:transparent;
  color:var(--ui-text-tertiary); cursor:pointer; font:inherit; }
.pstash-row:hover .pstash-del, .pstash-row.is-sel .pstash-del { visibility:visible; }
.pstash-del:hover { color:var(--ui-text-primary); background:var(--ui-control-hover-background); }
.pstash-foot { display:flex; gap:14px; padding:8px 14px; border-top:1px solid var(--ui-stroke-tertiary); font-size:0.68rem; color:var(--ui-text-quaternary); }
`

function ensureStyle() {
  if (document.getElementById('pstash-style')) return
  const s = document.createElement('style')
  s.id = 'pstash-style'
  s.textContent = STYLE
  document.head.appendChild(s)
}

// ── plugin ──────────────────────────────────────────────────────────────────

export default {
  id: ID,
  name: 'Stash',
  description: 'T3 Code-style prompt stash: Ctrl+S saves the half-written prompt, Ctrl+S on an empty box brings it back.',
  register(ctx) {
    CTX = ctx
    load()
    ensureStyle()

    ctx.register({
      id: 'stash-key',
      area: KEYBINDS_AREA,
      data: {
        id: `${ID}.stash`,
        label: 'Stash prompt / open stash',
        category: 'Stash',
        defaults: ['mod+s'],
        run: () => void stashOrOpen()
      }
    })
    ctx.register({
      id: 'stash-cmd',
      area: PALETTE_AREA,
      data: { id: `${ID}.stash`, label: 'Stash: stash prompt or restore', keywords: ['stash', 'save', 'draft', 'prompt'], run: () => void stashOrOpen() }
    })
    ctx.register({
      id: 'open-cmd',
      area: PALETTE_AREA,
      data: { id: `${ID}.open`, label: 'Stash: open stashed prompts', keywords: ['stash', 'drafts', 'restore'], run: () => ($entries.get().length ? openPicker() : void stashOrOpen()) }
    })
    ctx.register({ id: 'badge', area: COMPOSER_AREAS.actions, render: () => jsx(StashBadge, {}) })

    ctx.onDispose?.(() => {
      closePicker()
      document.getElementById('pstash-style')?.remove()
    })
  }
}
