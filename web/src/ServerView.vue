<script setup>
import { ref, computed } from 'vue'
import { store, act, place, when, seconds } from './api.js'
import JobProgress from './JobProgress.vue'
import BackupList from './BackupList.vue'
import ServerSettings from './ServerSettings.vue'

const props = defineProps({ s: Object }), emit = defineEmits(['restore'])
const open = ref(false), opening = ref('')
async function show(to) { opening.value = to; await act('open', { server: props.s.name, to }); opening.value = '' }
const job = to => store.data.jobs.find(j => ['backup', 'check', 'delete'].includes(j.type) && j.server === props.s.name && j.to === to && j.status === 'running')
const busy = computed(() => props.s.to.some(job))
const what = computed(() => ['files', props.s.mongodb !== 'off' && 'MongoDB', props.s.postgres !== 'off' && 'PostgreSQL'].filter(Boolean).join(', '))
const any = computed(() => props.s.places.some(p => p.runs.length))
// Only one button can have a key, so with several places it is the first one.
const first = p => p === props.s.places.find(x => x.runs.length && !x.open && !job(x.to))
</script>

<template>
  <section class="box stack">
    <h2>{{ s.name }}{{ open ? ' settings' : '' }}</h2>
    <ServerSettings v-if="open" :s="s" @close="open = false" />
    <template v-else>
      <div class="row">
        <button class="go" data-key="b" :disabled="busy" @click="act('backup', { server: s.name })">Back up</button>
        <button data-key="r" :disabled="!any" @click="emit('restore')">Restore</button>
        <button data-key="s" @click="open = true">Settings</button>
        <span class="soft">Saves {{ what }}</span>
      </div>
      <div v-for="(p, i) in s.places" :key="p.to" class="stack tight">
        <div class="row">
          <h3 class="grow">Backups on {{ place(p.to) }}</h3>
          <button v-if="p.runs.length && !p.open && !job(p.to)" :data-key="first(p) ? 'o' : undefined" :disabled="opening === p.to" @click="show(p.to)">{{ opening === p.to ? 'Opening…' : 'Open backups' }}</button>
        </div>
        <JobProgress v-if="job(p.to)" :job="job(p.to)" :first="!i" />
        <template v-else>
          <p v-if="p.last?.status === 'failed'" class="note bad">The backup {{ when(p.last.startedAt) }} failed: {{ p.last.error }}</p>
          <p v-for="w in p.last?.warnings || []" :key="w" class="note warn">{{ w }}</p>
          <p v-if="p.last?.lockMs != null" class="soft">MongoDB writes waited {{ seconds(p.last.lockMs) }} during the last backup.</p>
        </template>
        <div v-if="p.open" class="stack tight">
          <p>Your backups are open as folders, one for each date. You can copy files out, but not change them.<template v-if="s.mongodb !== 'off' || s.postgres !== 'off'"> Databases are not shown here: use Restore for them.</template></p>
          <div class="row"><span class="path grow going">{{ p.open }}</span><button :disabled="opening === p.to" @click="show(p.to)">Show folder</button><button @click="act('close', { server: s.name, to: p.to })">Close</button></div>
        </div>
        <BackupList v-if="p.runs.length || p.unfinished.length" :server="s.name" :p="p" :busy="busy" />
        <p v-else-if="!job(p.to)" class="soft">{{ p.loaded || p.last ? 'No backups yet.' : 'Reading backups…' }}</p>
      </div>
    </template>
  </section>
</template>
