<script setup>
import { ref, computed } from 'vue'
import { store, act, place, when } from './api.js'
import JobProgress from './JobProgress.vue'
import BackupList from './BackupList.vue'
import FileBrowser from './FileBrowser.vue'
import HistoryTable from './HistoryTable.vue'
import RestoreView from './RestoreView.vue'
import ServerSettings from './ServerSettings.vue'

const props = defineProps({ s: Object, view: String }), emit = defineEmits(['view'])
const from = ref(null), file = ref('') // the backup to restore, and the one file or folder of it
const cur = ref(null), chosen = ref('') // the backup and the file the person looks at now
function restore(run, path = '') { from.value = run; file.value = path; emit('view', 'restore') }
const mine = computed(() => store.data.jobs.filter(j => j.server === props.s.name && ['running', 'waiting'].includes(j.status)))
const jobs = computed(() => mine.value.filter(j => j.type !== 'restore'))
const restoring = computed(() => mine.value.find(j => j.type === 'restore'))
const past = computed(() => store.data.history.filter(h => h.server === props.s.name || h.target === props.s.name))
const failed = computed(() => props.s.places.filter(p => p.last?.status === 'failed' && !jobs.value.some(j => j.to === p.to)))
const on = p => (props.s.places.length > 1 ? ` to ${place(p.to)}` : '')
</script>

<template>
  <div class="col work">
    <section v-if="view === 'settings'" class="box fill" data-pane>
      <h2>{{ s.name }}: settings</h2>
      <ServerSettings class="body" :s="s" @close="emit('view', 'list')" />
    </section>
    <section v-else-if="view === 'restore' && (from || restoring)" class="box fill" data-pane>
      <h2>{{ s.name }}: restore</h2>
      <RestoreView class="body" :s="s" :from="from" :file="file" @close="emit('view', 'list')" />
    </section>
    <template v-else>
      <div class="tops" :class="{ busy: jobs.length }">
      <section class="box backups" data-pane data-main>
        <h2>{{ s.name }}: backups</h2>
        <div class="row">
          <button class="go" data-key="b" :disabled="jobs.length > 0" @click="act('backup', { server: s.name }, 'Backup started')">Back up now</button>
          <button data-key="s" @click="emit('view', 'settings')">Server settings</button>
        </div>
        <p v-for="p in failed" :key="p.to" class="note bad">The last backup{{ on(p) }}, {{ when(p.last.startedAt) }}, {{ p.last.error === 'Stopped' ? 'was stopped.' : `failed: ${p.last.error}` }}</p>
        <div v-if="restoring" class="row"><span class="warn">{{ restoring.status === 'waiting' ? `The restore to ${restoring.target} waits for you to confirm it.` : `A restore to ${restoring.target} is running.` }}</span><button data-key="v" @click="emit('view', 'restore')">Show it</button></div>
        <BackupList :s="s" :busy="jobs.length > 0" @restore="r => restore(r)" @choose="r => cur = r" />
      </section>
      <section v-if="cur" class="box files" data-pane>
        <h2>Files of {{ when(cur.time) }}</h2>
        <FileBrowser v-model="chosen" class="body" :server="s.name" :run="cur" />
        <p v-if="cur.has.mongodb || cur.has.postgres.length" class="soft">Also in this backup: {{ [cur.has.mongodb && 'MongoDB', cur.has.postgres.length && `PostgreSQL (${cur.has.postgres.join(', ')})`].filter(Boolean).join(', ') }}</p>
        <div v-if="chosen && !cur.bad" class="row"><button data-key="f" @click="restore(cur, chosen)">Restore only this</button><span class="path grow">{{ chosen }}</span></div>
        <p v-else-if="!cur.bad" class="soft">Open a folder to see its files, or to restore only one of them.</p>
      </section>
      </div>
      <section class="box activity" :class="{ busy: jobs.length }">
        <h2>{{ jobs.length ? 'Running now' : 'Last activity' }}</h2>
        <div class="body">
          <JobProgress v-for="j in jobs" :key="j.id" :job="j" />
          <template v-if="!jobs.length">
            <HistoryTable v-if="past.length" :list="past" />
            <p v-else class="soft">Nothing yet. While a backup runs, you see here which files are being copied.</p>
          </template>
        </div>
      </section>
    </template>
  </div>
</template>
