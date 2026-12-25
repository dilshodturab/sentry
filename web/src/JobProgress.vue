<script setup>
import { computed } from 'vue'
import { act, confirm, size } from './api.js'
const p = defineProps({ job: Object })
const bytes = n => (n < 1000 ? `${n} B` : size(n))
const pct = computed(() => Math.round((p.job.progress?.percent || 0) * 100))
const left = computed(() => { const s = p.job.progress?.left; return !s ? '' : s < 60 ? `, about ${s} s left` : s < 5400 ? `, about ${Math.round(s / 60)} min left` : `, about ${Math.round(s / 3600)} hours left` })
async function stop() {
  const restore = p.job.type === 'restore'
  if (await confirm({ title: `Stop this ${restore ? 'restore' : 'backup'}?`, text: restore ? 'The restore will not be finished.' : 'This backup will not be finished. The older ones stay as they are.', yes: 'Stop', no: 'Keep going' })) act('stop', { id: p.job.id })
}
</script>

<template>
  <div class="job">
    <div><span v-if="!job.progress" class="spinner going" /> {{ job.step }}<span v-if="job.progress?.total" class="soft">, {{ size(job.progress.done) }} of {{ size(job.progress.total) }}{{ left }}</span></div>
    <div class="row">
      <!-- Some steps have no known length: then there is a bar without a number. -->
      <div class="bar" role="progressbar" aria-label="Progress" :aria-valuenow="job.progress ? pct : undefined" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: `round(down, ${pct}%, 1ch)` }" /></div>
      <span style="width: 4ch; text-align: right">{{ job.progress ? `${pct}%` : '' }}</span>
      <button v-if="!['delete', 'check'].includes(job.type)" class="danger" @click="stop">Stop</button>
    </div>
    <div class="live" :class="{ files: job.files }">
      <div>
        <template v-if="job.files || job.current?.length">
          <h3>Copying now</h3>
          <div class="now"><div v-for="f in job.current" :key="f" class="path going">{{ f }}</div></div>
        </template>
        <h3>Steps</h3>
        <div v-for="(l, i) in job.log" :key="i" :class="{ warn: l.kind === 'warn', bad: l.kind === 'error' }">{{ l.text }}</div>
      </div>
      <div v-if="job.files">
        <h3>Copied files: {{ job.files.new }} new, {{ job.files.modified }} changed <span v-if="job.files.new + job.files.modified > job.files.list.length" class="soft">(the last {{ job.files.list.length }} are listed)</span></h3>
        <div v-for="f in job.files.list" :key="f.n" class="file"><span class="path">{{ f.path }}</span><span class="soft">{{ f.how === 'new' ? 'new' : 'changed' }}, {{ bytes(f.size) }}</span></div>
      </div>
    </div>
  </div>
</template>
