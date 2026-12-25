<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue'
import { store, load, act, size, when } from './api.js'
import ServerView from './ServerView.vue'
import ServerInfo from './ServerInfo.vue'
import AddServer from './AddServer.vue'
import HistoryView from './HistoryView.vue'
import SettingsView from './SettingsView.vue'
import PasswordDialog from './PasswordDialog.vue'
import ConfirmDialog from './ConfirmDialog.vue'

const TABS = { backups: 'Backups', history: 'History', settings: 'App settings' }
// views: what is open for each server (list, settings or restore).
const tab = ref('backups'), adding = ref(false), chosen = ref(''), views = reactive({})
load()

const d = computed(() => store.data)
const server = computed(() => d.value.servers.find(s => s.name === chosen.value) || d.value.servers[0])
const many = computed(() => d.value?.servers.length > 1)
const view = computed(() => (server.value && views[server.value.name]) || 'list')
const running = computed(() => d.value?.jobs.filter(j => ['running', 'waiting'].includes(j.status)) || [])
const newest = s => s.places.flatMap(p => p.runs).sort((a, b) => new Date(b.time) - new Date(a.time))[0]
const pct = j => (j.progress ? `${Math.round(j.progress.percent * 100)}%` : 'runs')
const doing = j => (j.status === 'waiting' ? 'confirm restore' : { backup: `backup ${pct(j)}`, restore: `restore ${pct(j)}`, check: 'checking', delete: 'deleting' }[j.type])
function state(s) {
  const j = running.value.find(j => j.server === s.name)
  if (j) return { css: j.status === 'waiting' ? 'warn' : 'going', text: doing(j) }
  if (s.places.some(p => p.last?.status === 'failed')) return { css: 'bad', text: 'failed' }
  if (newest(s)) return { css: 'good', text: 'ok' }
  return s.places.some(p => p.loaded || p.last) ? { css: 'warn', text: 'no backup' } : { css: 'soft', text: 'reading…' }
}
watch(() => running.value.map(j => `${j.server}: ${doing(j)}`).join(', '), t => { document.title = t || 'Server backup' })
function show(j) { tab.value = 'backups'; chosen.value = j.server; if (j.type === 'restore') views[j.server] = 'restore' }
function added(name) { adding.value = false; tab.value = 'backups'; chosen.value = name; views[name] = 'settings' }

// Keys: a button with data-key is pressed by that key, and arrows move in the lists (data-rows with data-row inside).
const visible = el => el.offsetParent && !el.disabled
const rowsOf = box => (box ? [...box.querySelectorAll('[data-row]')].filter(visible) : [])
const current = rows => rows.findIndex(r => r.matches('[aria-current=true], [aria-selected=true]'))
function move(scope, step) {
  // Without focus the arrows start in the backups. While a form is open they must not jump to another server.
  const lists = [...scope.querySelectorAll('[data-rows]')].filter(b => rowsOf(b).length && (view.value === 'list' || !b.matches('.servers')))
  const box = document.activeElement?.closest('[data-rows]') || lists.find(b => b.closest('[data-main]')) || lists.at(-1)
  if (!box) return false
  const rows = rowsOf(box), focused = rows.indexOf(document.activeElement?.closest('[data-row]')), at = focused < 0 ? current(rows) : focused
  ;(rows[at + step] || rows[Math.max(at, 0)])?.focus(); return true
}
function cross(step) {
  const panes = [...document.querySelectorAll('[data-pane]')], own = panes.findIndex(p => p.contains(document.activeElement))
  let at = (own < 0 ? panes.findIndex(p => p.matches('[data-main]')) : own) + step
  while (panes[at] && !rowsOf(panes[at]).length) at += step // nothing to choose there
  const rows = rowsOf(panes[at])
  rows[Math.max(current(rows), 0)]?.focus(); return rows.length > 0
}
function key(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const el = e.target, popup = document.querySelector('dialog[open]'), scope = popup || document
  const typing = el.matches?.('input:not([type=checkbox]):not([type=radio]), select')
  const step = { ArrowDown: 1, ArrowUp: -1, ...(!typing && { j: 1, k: -1 }) }[e.key]
  if (step && el.type !== 'radio' && !el.matches?.('select') && (!typing || popup) && move(scope, step)) return e.preventDefault()
  if (typing) { if (e.key === 'Escape' && !popup) el.blur(); return }
  if (popup && e.key === 'Escape') return // the popup closes itself
  if (e.key === 'Escape' && store.toast?.bad) { store.toast = null; return }
  const side = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
  if (side && el.type !== 'radio') {
    const fold = el.closest?.('.tree .check')?.querySelector('[aria-expanded]')
    if (fold) { if ((fold.getAttribute('aria-expanded') === 'true') === side < 0) fold.click(); return e.preventDefault() }
    if (!popup && cross(side)) return e.preventDefault()
  }
  const b = [...scope.querySelectorAll('[data-key]')].find(b => b.dataset.key === e.key && visible(b))
  if (b && !e.repeat) { e.preventDefault(); b.click() }
}
onMounted(() => addEventListener('keydown', key)); onUnmounted(() => removeEventListener('keydown', key))
const hints = computed(() => (tab.value !== 'backups' || !server.value ? [['tab', 'next button']]
  : view.value !== 'list' ? [['tab', 'next field'], ['space', 'tick'], ['esc', 'back']]
    : [['↑↓', 'choose a backup'], ['←→', 'servers, backups, files'], ['space', 'tick'], ['enter', 'open in file manager']]).concat([['1-3', 'pages']]))
</script>

<template>
  <div class="app">
    <header>
      <strong>Server backup</strong>
      <nav aria-label="Pages">
        <button v-for="(label, k, i) in TABS" :key="k" :data-key="i + 1" :aria-current="tab === k ? 'page' : undefined" @click="tab = k">{{ label }}</button>
      </nav>
      <template v-if="tab !== 'backups'"><button v-for="j in running" :key="j.id" class="link" @click="show(j)">{{ j.server }}: {{ doing(j) }}</button></template>
    </header>
    <main v-if="d">
      <p v-if="store.offline" class="note bad" role="alert">{{ store.offline }}</p>
      <p v-for="p in d.problems" :key="p" class="note warn">{{ p }}</p>
      <p v-if="d.space.low" class="note bad">The backup disk is almost full: {{ size(d.space.free) }} free. Delete old backups, or choose a bigger disk in App settings.</p>

      <div v-show="tab === 'backups'" class="page" :class="{ panes: server }">
        <div v-if="server" class="col side">
          <section class="box" data-pane>
            <h2>Servers</h2>
            <div class="rows servers body" data-rows>
              <button v-for="s in d.servers" :key="s.name" data-row :tabindex="s === server ? 0 : -1" :aria-current="s === server" @focus="chosen = s.name" @click="chosen = s.name">
                <span class="name">{{ s.name }}</span><span :class="state(s).css">{{ state(s).text }}</span>
                <span class="soft">{{ newest(s) ? when(newest(s).time) : 'never' }}</span>
              </button>
            </div>
            <div class="row">
              <button data-key="a" @click="adding = true">Add server</button>
              <button v-if="many" data-key="B" :disabled="running.some(j => j.type === 'backup')" @click="act('backup-all', {}, 'Backup of all servers started')">Back up all</button>
            </div>
          </section>
          <ServerInfo :s="server" />
        </div>
        <!-- Kept alive, so settings that are not saved yet survive a look at another server. -->
        <KeepAlive><ServerView v-if="server" :key="server.name" :s="server" :view="view" @view="v => views[server.name] = v" /></KeepAlive>
        <section v-if="!server" class="box fill">
          <h2>Start here</h2>
          <p>Add the server you want to back up. Then choose its folders and press Back up now.</p>
          <div><button class="go" data-key="a" @click="adding = true">Add server</button></div>
        </section>
      </div>
      <HistoryView v-if="tab === 'history'" />
      <SettingsView v-else-if="tab === 'settings'" />
    </main>
    <p v-else class="soft">{{ store.offline || 'Loading…' }}</p>
    <footer :class="{ error: store.toast?.bad }">
      <div v-if="!store.toast" class="keys"><span v-for="[k, text] in hints" :key="k"><kbd>{{ k }}</kbd> {{ text }}</span></div>
      <div role="status" :class="{ good: store.toast && !store.toast.bad }">{{ store.toast?.text }}</div>
      <button v-if="store.toast?.bad" class="link" @click="store.toast = null">Close (esc)</button>
    </footer>
    <AddServer v-if="adding" @close="adding = false" @added="added" />
    <ConfirmDialog v-if="store.confirm" />
    <PasswordDialog v-if="store.ask" :key="store.ask.host" />
  </div>
</template>
