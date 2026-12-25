<script setup>
import { ref, computed, watch } from 'vue'
import { store, act, call, has, when, size } from './api.js'
import JobProgress from './JobProgress.vue'
import FileBrowser from './FileBrowser.vue'

const props = defineProps({ s: Object, from: Object, file: String }), emit = defineEmits(['close'])
const target = ref(''), mode = ref(props.file ? 'one' : 'all'), hosts = ref([]), keepPlace = ref(false), install = ref(true), typed = ref(''), jobId = ref(null)
const only = ref(props.file || '')
const targets = computed(() => [...new Set([...store.data.servers.map(s => s.name), ...hosts.value])])
call('ssh-hosts').then(h => { hosts.value = h }).catch(() => {})

// Also finds the restore again after the page was reloaded or left.
const mine = computed(() => store.data.jobs.filter(j => j.type === 'restore' && j.server === props.s.name))
const job = computed(() => mine.value.find(j => j.id === jobId.value) || mine.value.find(j => ['running', 'waiting'].includes(j.status)))
watch(job, j => { if (j) jobId.value = j.id }, { immediate: true })

const newPlace = computed(() => only.value && `/root/restored-${props.from.id.slice(0, 8)}/${only.value.split('/').at(-1)}`)

async function prepare() {
  const r = await act('restore/prepare', { server: props.s.name, to: props.from.to, run: props.from.id, target: target.value, install: install.value, ...(mode.value === 'one' && { only: only.value, onlyTo: keepPlace.value ? only.value : newPlace.value }) })
  if (r) { jobId.value = r.id; typed.value = '' }
}
async function apply() { const r = await act('restore/apply', { id: job.value.id, confirm: typed.value.trim() }); if (r) jobId.value = r.id }
async function discard() { if (await act('restore/discard', { id: job.value.id }, 'Restore cancelled. Nothing was changed.')) emit('close') }
</script>

<template>
  <div v-if="job" class="stack">
    <template v-if="job.status === 'running'">
      <p>{{ job.preview ? `Replacing files and databases on ${job.target}.` : `Copying the backup to ${job.target}. Nothing is replaced yet: you confirm that in the next step.` }}</p>
      <JobProgress :job="job" />
      <div class="row"><button data-key="Escape" @click="emit('close')">Back</button><span class="soft">The restore continues if you leave this page.</span></div>
    </template>

    <template v-else-if="job.status === 'waiting'">
      <p>The backup from {{ when(job.preview.time) }} is ready on {{ job.target }}. <strong>Nothing has changed there yet.</strong> If you continue:</p>
      <ul class="changes">
        <li v-if="job.only"><span class="path">{{ job.only }}</span> goes to <span class="path">{{ job.onlyTo }}</span></li>
        <li>{{ job.preview.newFiles }} new files, {{ job.preview.changedFiles }} {{ job.only && job.only !== job.onlyTo ? 'files are different from the ones on the server, and those stay' : 'files are replaced (the old ones are saved first)' }}</li>
        <li v-if="job.preview.mongodb">MongoDB: <strong>all databases are replaced</strong> ({{ size(job.preview.mongodb.bytes) }}). The old folder is kept.</li>
        <li v-if="job.preview.postgres.length">PostgreSQL: <strong>{{ job.preview.postgres.join(', ') }}</strong> {{ job.preview.postgres.length > 1 ? 'are' : 'is' }} replaced. The old data is not kept.</li>
      </ul>
      <details v-if="job.preview.files.length"><summary data-key="d">Show files</summary><div class="log"><div v-for="x in job.preview.files" :key="x.path" :class="{ warn: x.how === 'changed' }">{{ x.how === 'changed' ? 'replace' : 'new' }} {{ x.path }}</div></div></details>
      <p v-for="w in job.warnings" :key="w" class="note warn">{{ w }}</p>
      <form class="stack" @submit.prevent="apply">
        <div class="stack tight"><label for="confirm">To confirm, type the name of the server that will change: <strong>{{ job.target }}</strong></label><input id="confirm" v-model="typed" autocomplete="off"></div>
        <div class="row"><button class="go" :disabled="typed.trim() !== job.target">Restore to {{ job.target }}</button><button type="button" class="danger" @click="discard">Cancel this restore</button><button type="button" data-key="Escape" @click="emit('close')">Decide later</button></div>
      </form>
    </template>

    <template v-else>
      <p :class="job.status === 'failed' ? 'note bad' : 'good'">{{ job.status === 'done' ? `Restore to ${job.target} finished.` : `Restore to ${job.target} failed: ${job.error}` }}</p>
      <div v-if="job.sites?.length" class="stack tight">
        <h3>Sites on the new server</h3>
        <div v-for="x in job.sites" :key="x.name" class="row"><span :class="x.ok ? 'good' : 'bad'">{{ x.ok ? 'ok' : 'failed' }}</span>{{ x.name }} <span class="soft">{{ x.ok ? `answers (${x.code})` : x.code ? `error ${x.code}` : 'does not answer' }}</span></div>
        <p class="soft">Now point your domain (DNS) to the IP address of {{ job.target }}.</p>
      </div>
      <p v-for="w in job.warnings" :key="w" class="note warn">{{ w }}</p>
      <details><summary data-key="d">Details</summary><div class="log"><div v-for="(l, i) in job.log" :key="i">{{ l.text }}</div></div></details>
      <div class="row"><button data-key="Escape" @click="emit('close')">Back to the backups</button><button v-if="from && job.status === 'failed'" @click="jobId = null">Try again</button></div>
    </template>
  </div>

  <form v-else-if="from" class="stack" @submit.prevent="prepare">
    <div class="fields">
      <span class="label">Backup</span>
      <div>{{ when(from.time) }} <span class="soft">({{ has(from) }}, {{ size(from.bytes) }})</span></div>
      <span class="label">What</span>
      <div>
        <label class="check"><input v-model="mode" name="mode" type="radio" value="all"> Everything: files, databases and services</label>
        <label class="check"><input v-model="mode" name="mode" type="radio" value="one"> One file or folder</label>
      </div>
      <template v-if="mode === 'one'">
        <span class="label">Choose it</span>
        <div class="stack tight">
          <FileBrowser v-if="!file" v-model="only" class="tree" :server="s.name" :run="from" />
          <template v-if="only">
            <p>Chosen: <strong class="path">{{ only }}</strong></p>
            <label class="check"><input v-model="keepPlace" name="keep" type="radio" :value="false"> <span>Put it in a new folder: <span class="path">{{ newPlace }}</span></span></label>
            <label class="check"><input v-model="keepPlace" name="keep" type="radio" :value="true"> Put it back in its old place and replace what is there</label>
          </template>
          <p v-else class="soft">Click a file to choose it, or open a folder to choose the whole folder.</p>
        </div>
      </template>
      <label for="r-target">To server</label>
      <div class="stack tight">
        <select id="r-target" v-model="target" required><option value="" disabled>Choose a server</option><option v-for="t in targets" :key="t" :value="t">{{ t }}{{ t === s.name ? ' (the same server)' : '' }}</option></select>
        <p v-if="target === s.name && mode === 'all'" class="note warn">This is the server the backup came from. What changed on it since then is replaced.</p>
      </div>
      <template v-if="mode === 'all'">
        <span class="label">Programs</span>
        <label class="check"><input v-model="install" type="checkbox"> Install Nginx, Node.js, MongoDB and PostgreSQL if they are missing</label>
      </template>
    </div>
    <div class="row"><button class="go" :disabled="!target || (mode === 'one' && !only)">Continue</button><button type="button" data-key="Escape" @click="emit('close')">Cancel</button><span class="soft">Nothing is replaced yet. First you see what will change.</span></div>
  </form>
</template>
