<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { store, load, act, size, when } from './api.js'
import ServerView from './ServerView.vue'
import RestoreView from './RestoreView.vue'
import HistoryView from './HistoryView.vue'
import SettingsView from './SettingsView.vue'
import PasswordDialog from './PasswordDialog.vue'

const TABS = { servers: 'Servers', restore: 'Restore', history: 'History', settings: 'Settings' }
const tab = ref('servers'), adding = ref(false), hosts = ref([]), name = ref(''), restoreFrom = ref(null), chosen = ref('')
load()

const d = computed(() => store.data)
const server = computed(() => d.value.servers.find(s => s.name === chosen.value) || d.value.servers[0])
const running = computed(() => d.value?.jobs.some(j => j.type === 'backup' && j.status === 'running'))
const free = computed(() => {
  const s = d.value.space
  return `${size(s.free)} free${s.daysLeft === null ? '' : s.daysLeft > 730 ? ', enough for years' : `, about ${s.daysLeft} days`}`
})
const newest = s => s.places.flatMap(p => p.runs).sort((a, b) => new Date(b.time) - new Date(a.time))[0]
function state(s) {
  const j = d.value.jobs.find(j => j.server === s.name && j.status === 'running' && ['backup', 'check', 'delete'].includes(j.type))
  if (j) return { css: 'going', text: { backup: `backing up ${Math.round((j.progress?.percent || 0) * 100)}%`, check: 'checking', delete: 'deleting' }[j.type] }
  if (s.places.some(p => p.last?.status === 'failed')) return { css: 'bad', text: 'failed' }
  if (newest(s)) return { css: 'good', text: 'ok' }
  return s.places.some(p => p.loaded || p.last) ? { css: 'warn', text: 'no backup' } : { css: 'soft', text: 'reading…' }
}
async function openAdd() {
  adding.value = !adding.value
  if (adding.value) hosts.value = (await act('ssh-hosts', undefined)) || []
}
async function add() {
  const n = name.value.trim()
  if (await act('servers', { name: n }, 'Server added. Check its settings before the first backup.')) { name.value = ''; adding.value = false; chosen.value = n }
}
function restore(from) { restoreFrom.value = from; tab.value = 'restore' }

// Every button with data-key shows that key and is pressed by it.
function key(e) {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return
  const el = e.target
  if (el.matches?.('input:not([type=checkbox]):not([type=radio]), select')) { if (e.key === 'Escape') el.blur(); return }
  const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key]
  if (step && tab.value === 'servers' && d.value?.servers.length > 1 && el.type !== 'radio') {
    const all = d.value.servers, to = all[all.indexOf(server.value) + step]
    if (to) chosen.value = to.name
    return e.preventDefault()
  }
  const b = [...document.querySelectorAll('[data-key]')].find(b => b.dataset.key === e.key && b.offsetParent && !b.disabled)
  if (b && !e.repeat) { e.preventDefault(); b.click() }
}
onMounted(() => addEventListener('keydown', key)); onUnmounted(() => removeEventListener('keydown', key))
const vFocus = { mounted: el => el.focus() }
</script>

<template>
  <div class="app">
    <header>
      <strong>Server backup</strong>
      <nav aria-label="Pages">
        <button v-for="(label, k, i) in TABS" :key="k" :data-key="i + 1" :aria-current="tab === k ? 'page' : undefined" @click="tab = k">{{ label }}</button>
      </nav>
      <span v-if="d" class="soft">{{ free }}</span>
    </header>
    <main v-if="d" class="stack">
      <p v-if="store.offline" class="note bad" role="alert">{{ store.offline }}</p>
      <p v-for="p in d.problems" :key="p" class="note warn">{{ p }}</p>
      <p v-if="d.space.low" class="note bad">The backup disk is almost full: {{ free }}. Delete old backups on the Servers page, or choose a bigger disk in Settings.</p>

      <div v-show="tab === 'servers'" class="stack">
        <section v-if="d.servers.length" class="box stack">
          <h2>Servers</h2>
          <div class="servers">
            <div class="soft"><span /><span>Name</span><span>State</span><span>Last good backup</span><span>Size</span><span>Schedule</span></div>
            <button v-for="s in d.servers" :key="s.name" :aria-current="s === server" @click="chosen = s.name">
              <span>{{ s === server ? '>' : '' }}</span><span>{{ s.name }}</span><span :class="state(s).css">{{ state(s).text }}</span>
              <span>{{ newest(s) ? when(newest(s).time) : '-' }}</span><span>{{ newest(s) ? size(newest(s).bytes) : '-' }}</span><span>{{ s.schedule === 'off' ? 'none' : s.schedule }}</span>
            </button>
          </div>
          <div class="row">
            <button data-key="a" :aria-expanded="adding" @click="openAdd">Add server</button>
            <button v-if="d.servers.length > 1" data-key="B" :disabled="running" @click="act('backup-all', {}, 'Backup started')">Back up all</button>
          </div>
        </section>
        <form v-if="adding || !d.servers.length" class="box stack" @submit.prevent="add">
          <h2>Add a server</h2>
          <p class="soft">Use a name from your SSH config (~/.ssh/config). "ssh NAME" must work without a password.</p>
          <div class="row">
            <input v-model="name" v-focus class="grow" list="hosts" placeholder="server-1" aria-label="Server name" required @focus="hosts.length || act('ssh-hosts', undefined).then(h => hosts = h || [])">
            <datalist id="hosts"><option v-for="h in hosts" :key="h" :value="h" /></datalist>
            <button class="go">Add</button>
            <button v-if="d.servers.length" type="button" data-key="Escape" @click="adding = false">Cancel</button>
          </div>
        </form>
        <!-- Kept alive, so settings that are not saved yet survive a look at another server. -->
        <KeepAlive><ServerView v-if="server" :key="server.name" :s="server" @restore="restore(server.name)" /></KeepAlive>
      </div>
      <RestoreView v-if="tab === 'restore'" :start="restoreFrom" />
      <HistoryView v-else-if="tab === 'history'" />
      <SettingsView v-else-if="tab === 'settings'" />
    </main>
    <p v-else class="soft">{{ store.offline || 'Loading…' }}</p>
    <footer>
      <div role="status" :class="store.toast?.bad ? 'bad' : 'good'">{{ store.toast?.text }}</div>
      <div v-if="!store.toast" class="keys"><span v-if="tab === 'servers' && d?.servers.length > 1"><kbd>↑↓</kbd> choose a server</span><span><kbd>1-4</kbd> pages</span><span><kbd>tab</kbd> next button</span><span><kbd>space</kbd> tick or press</span></div>
    </footer>
    <PasswordDialog v-if="store.ask" :key="store.ask.host" />
  </div>
</template>
