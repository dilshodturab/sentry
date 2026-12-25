<script setup>
import { ref, computed } from 'vue'
import { store, act, place, when, size, seconds } from './api.js'
import JobProgress from './JobProgress.vue'
import BackupList from './BackupList.vue'
import ServerSettings from './ServerSettings.vue'

const props = defineProps({ s: Object }), emit = defineEmits(['restore'])
const open = ref(false), opening = ref(''), listed = ref('')
async function show(to) { opening.value = to; await act('open', { server: props.s.name, to }); opening.value = '' }
const job = to => store.data.jobs.find(j => ['backup', 'check', 'delete'].includes(j.type) && j.server === props.s.name && j.to === to && j.status === 'running')
const busy = computed(() => props.s.to.some(job))
const what = computed(() => ['Files', props.s.mongodb !== 'off' && 'MongoDB', props.s.postgres !== 'off' && 'PostgreSQL'].filter(Boolean).join(', '))
const any = computed(() => props.s.places.some(p => p.runs.length))
</script>

<template>
  <section class="panel stack">
    <div class="row">
      <div class="grow">
        <h2>{{ s.name }}</h2>
        <p class="soft small">{{ what }} · {{ s.schedule === 'off' ? 'only when you click' : s.schedule }}</p>
      </div>
      <button :aria-expanded="open" @click="open = !open">Settings</button>
      <button :disabled="!any" @click="emit('restore')">Restore</button>
      <button class="go" :disabled="busy" @click="act('backup', { server: s.name })">Back up</button>
    </div>
    <div class="places">
      <div v-for="p in s.places" :key="p.to">
        <JobProgress v-if="job(p.to)" :job="job(p.to)" />
        <div v-else class="stack tight">
          <div class="row">
            <span class="dot" :class="p.last?.status === 'failed' ? 'bad' : p.runs.length ? 'good' : ''" />
            <span class="grow">
              <template v-if="p.runs.length">Last good backup to {{ place(p.to) }}: {{ when(p.runs[0].time) }}</template>
              <template v-else-if="p.loaded || p.last">No backup on {{ place(p.to) }} yet</template>
              <template v-else>Reading backups on {{ place(p.to) }}…</template>
            </span>
            <span v-if="p.runs.length" class="soft small">{{ size(p.runs[0].bytes) }}, last one added {{ size(p.runs[0].added) }}<template v-if="p.last?.lockMs != null"> · MongoDB writes waited {{ seconds(p.last.lockMs) }}</template></span>
            <button v-if="p.runs.length || p.unfinished.length" :aria-expanded="listed === p.to" @click="listed = listed === p.to ? '' : p.to">{{ listed === p.to ? 'Hide list' : `All backups (${p.runs.length + p.unfinished.length})` }}</button>
            <button v-if="p.runs.length && !p.open" :disabled="opening === p.to" @click="show(p.to)">{{ opening === p.to ? 'Opening…' : 'Open backups' }}</button>
          </div>
          <BackupList v-if="listed === p.to && (p.runs.length || p.unfinished.length)" :server="s.name" :p="p" :busy="busy" />
          <div v-if="p.open" class="note stack tight small">
            <p>Your backups are open as folders, one for each date. You can copy files out, but not change them.<template v-if="s.mongodb !== 'off' || s.postgres !== 'off'"> Databases are not shown here: use Restore for them.</template></p>
            <div class="row"><span class="mono grow">{{ p.open }}</span><button :disabled="opening === p.to" @click="show(p.to)">Show folder</button><button @click="act('close', { server: s.name, to: p.to })">Close</button></div>
          </div>
          <p v-if="p.last?.status === 'failed'" class="note bad small">The backup {{ when(p.last.startedAt) }} failed: {{ p.last.error }}</p>
          <p v-for="w in p.last?.warnings || []" :key="w" class="note warn small">{{ w }}</p>
        </div>
      </div>
    </div>
    <ServerSettings v-if="open" :s="s" @close="open = false" />
  </section>
</template>
