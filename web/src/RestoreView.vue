<script setup>
import { ref, computed, watch } from 'vue'
import { store, act, call, toast, when, size, place } from './api.js'
import JobProgress from './JobProgress.vue'

const props = defineProps({ start: String })
const servers = computed(() => store.data.servers)
const server = ref(props.start || servers.value[0]?.name), to = ref(''), run = ref(''), target = ref(''), mode = ref('all'), hosts = ref([])
const path = ref('/'), items = ref(null), only = ref(null), keepPlace = ref(false), install = ref(true), typed = ref(''), jobId = ref(null)

const src = computed(() => servers.value.find(s => s.name === server.value))
const places = computed(() => src.value?.places.filter(p => p.runs.length) || [])
const runs = computed(() => places.value.find(p => p.to === to.value)?.runs || [])
watch(places, p => { if (!p.some(x => x.to === to.value)) to.value = p[0]?.to || '' }, { immediate: true })
watch(runs, r => { if (!r.some(x => x.id === run.value)) run.value = r[0]?.id || '' }, { immediate: true })
const targets = computed(() => [...new Set([...hosts.value, ...servers.value.map(s => s.name)])])
call('ssh-hosts').then(h => { hosts.value = h }).catch(() => {})

// Find the restore again after the page was reloaded or left.
const job = computed(() => store.data.jobs.find(j => j.id === jobId.value) || store.data.jobs.find(j => j.type === 'restore' && ['running', 'waiting'].includes(j.status)))
const has = r => ['files', r.has.mongodb && 'MongoDB', r.has.postgres.length && 'PostgreSQL'].filter(Boolean).join(', ')

async function browse(p) {
  items.value = null; path.value = p
  try { items.value = await call('browse', { server: server.value, to: to.value, run: run.value, path: p }) } catch (e) { toast(e.message, true); items.value = [] }
}
watch([mode, run], () => { only.value = null; if (mode.value === 'one' && run.value) browse('/') })
const newPlace = computed(() => only.value && `/root/restored-${run.value.slice(0, 8)}/${only.value.split('/').at(-1)}`)

async function prepare() {
  const r = await act('restore/prepare', { server: server.value, to: to.value, run: run.value, target: target.value, install: install.value, ...(mode.value === 'one' && { only: only.value, onlyTo: keepPlace.value ? only.value : newPlace.value }) })
  if (r) { jobId.value = r.id; typed.value = '' }
}
async function apply() { const r = await act('restore/apply', { id: job.value.id, confirm: typed.value.trim() }); if (r) jobId.value = r.id }
async function discard() { await act('restore/discard', { id: job.value.id }, 'Nothing was changed'); jobId.value = null }
</script>

<template>
  <h1>Restore</h1>

  <section v-if="job" class="panel stack">
    <h2>{{ job.server }} → {{ job.target }}</h2>
    <JobProgress v-if="job.status === 'running'" :job="job" />

    <template v-else-if="job.status === 'waiting'">
      <p>Nothing has changed on {{ job.target }} yet. This backup is from {{ when(job.preview.time) }}. If you continue:</p>
      <ul class="stack tight" style="margin: 0">
        <li v-if="job.only"><span class="mono">{{ job.only }}</span> goes to <span class="mono">{{ job.onlyTo }}</span></li>
        <li>{{ job.preview.newFiles }} new files, {{ job.preview.changedFiles }} {{ job.only && job.only !== job.onlyTo ? 'files are different from the ones on the server, and those stay' : 'files are replaced (the old ones are saved first)' }}</li>
        <li v-if="job.preview.mongodb">MongoDB: <strong>all databases are replaced</strong> ({{ size(job.preview.mongodb.bytes) }}). The old folder is kept.</li>
        <li v-if="job.preview.postgres.length">PostgreSQL: <strong>{{ job.preview.postgres.join(', ') }}</strong> {{ job.preview.postgres.length > 1 ? 'are' : 'is' }} replaced. The old data is not kept.</li>
      </ul>
      <details v-if="job.preview.files.length"><summary>Show files</summary><div class="log mono"><div v-for="x in job.preview.files" :key="x.path" :class="{ warn: x.how === 'changed' }">{{ x.how === 'changed' ? 'replace' : 'new' }} {{ x.path }}</div></div></details>
      <p v-for="w in job.warnings" :key="w" class="note warn small">{{ w }}</p>
      <form class="stack tight" @submit.prevent="apply">
        <label for="confirm">Type <strong>{{ job.target }}</strong> to confirm</label>
        <div class="row"><input id="confirm" v-model="typed" class="grow" autocomplete="off"><button class="go" :disabled="typed.trim() !== job.target">Restore to {{ job.target }}</button><button type="button" @click="discard">Cancel</button></div>
      </form>
    </template>

    <template v-else>
      <p class="note" :class="{ bad: job.status === 'failed' }">{{ job.status === 'done' ? 'Restore finished.' : `Restore failed: ${job.error}` }}</p>
      <div v-if="job.sites?.length" class="stack tight">
        <h3>Sites on the new server</h3>
        <div v-for="x in job.sites" :key="x.name" class="row"><span class="dot" :class="x.ok ? 'good' : 'bad'" />{{ x.name }} <span class="soft small">{{ x.ok ? `answers (${x.code})` : x.code ? `error ${x.code}` : 'does not answer' }}</span></div>
        <p class="soft small">Now point your domain (DNS) to the IP address of {{ job.target }}.</p>
      </div>
      <p v-for="w in job.warnings" :key="w" class="note warn small">{{ w }}</p>
      <details><summary>Details</summary><div class="log small"><div v-for="(l, i) in job.log" :key="i">{{ l.text }}</div></div></details>
      <div><button @click="jobId = null">Start another restore</button></div>
    </template>
  </section>

  <p v-else-if="!servers.some(s => s.places.some(p => p.runs.length))" class="soft">There are no backups yet. Make one on the Servers page first.</p>

  <form v-else class="panel stack" @submit.prevent="prepare">
    <div class="fields">
      <label for="r-server">Backup of</label>
      <select id="r-server" v-model="server"><option v-for="s in servers" :key="s.name">{{ s.name }}</option></select>
      <template v-if="places.length">
        <label for="r-to">Kept on</label>
        <select id="r-to" v-model="to"><option v-for="p in places" :key="p.to" :value="p.to">{{ place(p.to) }}</option></select>
        <label for="r-run">Date</label>
        <select id="r-run" v-model="run"><option v-for="r in runs" :key="r.id" :value="r.id">{{ when(r.time) }} · {{ has(r) }} · {{ size(r.bytes) }}</option></select>
        <span class="label">What</span>
        <div>
          <label class="check"><input v-model="mode" type="radio" value="all"> Everything: files, databases and services</label>
          <label class="check"><input v-model="mode" type="radio" value="one"> One file or folder</label>
        </div>
        <template v-if="mode === 'one'">
          <span class="label">Choose it</span>
          <div class="stack tight">
            <div class="row"><span class="mono grow">{{ path }}</span><button v-if="path !== '/'" type="button" @click="browse(path.slice(0, path.lastIndexOf('/')) || '/')">Up</button></div>
            <div class="tree">
              <p v-if="!items" class="soft small" role="status"><span class="spinner" /> Loading…</p>
              <p v-else-if="!items.length" class="soft small">This folder is empty</p>
              <label v-for="i in items || []" :key="i.path" class="check"><input v-model="only" type="radio" :value="i.path"><button v-if="i.type === 'dir'" type="button" class="link mono" @click="browse(i.path)">{{ i.name }}/</button><span v-else class="mono">{{ i.name }}</span></label>
            </div>
            <template v-if="only">
              <label class="check"><input v-model="keepPlace" type="radio" :value="false"> Put it in <span class="mono">{{ newPlace }}</span></label>
              <label class="check"><input v-model="keepPlace" type="radio" :value="true"> Put it back in <span class="mono">{{ only }}</span> and replace what is there</label>
            </template>
          </div>
        </template>
        <label for="r-target">Restore to</label>
        <select id="r-target" v-model="target" required><option value="" disabled>Choose a server from your SSH config</option><option v-for="t in targets" :key="t">{{ t }}</option></select>
        <template v-if="mode === 'all'">
          <span class="label">Programs</span>
          <label class="check"><input v-model="install" type="checkbox"> Install Nginx, Node.js, MongoDB and PostgreSQL if they are missing</label>
        </template>
      </template>
      <template v-else><span /><p class="soft">This server has no backups yet.</p></template>
    </div>
    <div class="row"><button class="go" :disabled="!run || !target || (mode === 'one' && !only)">Check what will change</button><span class="soft small">You confirm before anything is replaced.</span></div>
  </form>
</template>
