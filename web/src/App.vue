<script setup>
import { ref, computed } from 'vue'
import { store, load, act, size } from './api.js'
import ServerCard from './ServerCard.vue'
import RestoreView from './RestoreView.vue'
import HistoryView from './HistoryView.vue'
import SettingsView from './SettingsView.vue'
import PasswordDialog from './PasswordDialog.vue'

const TABS = { servers: 'Servers', restore: 'Restore', history: 'History', settings: 'Settings' }
const tab = ref('servers'), adding = ref(false), hosts = ref([]), name = ref(''), restoreFrom = ref(null)
load()

const d = computed(() => store.data)
const running = computed(() => d.value?.jobs.some(j => j.type === 'backup' && j.status === 'running'))
const free = computed(() => {
  const s = d.value.space
  return `${size(s.free)} free${s.daysLeft === null ? '' : s.daysLeft > 730 ? ', enough for years' : `, about ${s.daysLeft} days`}`
})
async function openAdd() {
  adding.value = !adding.value
  if (adding.value) hosts.value = (await act('ssh-hosts', undefined)) || []
}
async function add() { if (await act('servers', { name: name.value.trim() }, 'Server added. Check its settings before the first backup.')) { name.value = ''; adding.value = false } }
function restore(server) { restoreFrom.value = server; tab.value = 'restore' }
</script>

<template>
  <div class="app">
    <header>
      <strong>Server backup</strong>
      <nav aria-label="Pages">
        <button v-for="(label, k) in TABS" :key="k" :aria-current="tab === k ? 'page' : undefined" @click="tab = k">{{ label }}</button>
      </nav>
    </header>
    <main v-if="d" class="stack">
      <p v-if="store.offline" class="note bad" role="alert">{{ store.offline }}</p>
      <p v-for="p in d.problems" :key="p" class="note warn">{{ p }}</p>
      <p v-if="d.space.low" class="note bad">The backup disk is almost full: {{ free }}. Delete old backups on the server cards, or choose a bigger disk in Settings.</p>

      <template v-if="tab === 'servers'">
        <div class="row">
          <div class="grow"><h1>Servers</h1><p class="soft small">Backup disk: {{ free }}</p></div>
          <button @click="openAdd">Add server</button>
          <button v-if="d.servers.length" class="go" :disabled="running" @click="act('backup-all', {}, 'Backup started')">Back up all</button>
        </div>
        <form v-if="adding || !d.servers.length" class="panel stack" @submit.prevent="add">
          <h2>Add a server</h2>
          <p class="soft">Use a name from your SSH config (<span class="mono">~/.ssh/config</span>). <span class="mono">ssh NAME</span> must work without a password.</p>
          <div class="row">
            <input v-model="name" class="grow" list="hosts" placeholder="server-1" aria-label="Server name" required @focus="hosts.length || act('ssh-hosts', undefined).then(h => hosts = h || [])">
            <datalist id="hosts"><option v-for="h in hosts" :key="h" :value="h" /></datalist>
            <button class="go">Add</button>
          </div>
        </form>
        <ServerCard v-for="s in d.servers" :key="s.name" :s="s" @restore="restore(s.name)" />
      </template>
      <RestoreView v-else-if="tab === 'restore'" :start="restoreFrom" />
      <HistoryView v-else-if="tab === 'history'" />
      <SettingsView v-else />
    </main>
    <p v-else class="soft">{{ store.offline || 'Loading…' }}</p>
    <PasswordDialog v-if="store.ask" :key="store.ask.host" />
    <div v-if="store.toast" class="toast" :class="{ bad: store.toast.bad }" role="status">{{ store.toast.text }}</div>
  </div>
</template>
