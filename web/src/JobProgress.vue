<script setup>
import { computed } from 'vue'
import { act, size } from './api.js'
const p = defineProps({ job: Object, first: { type: Boolean, default: true } })
const bytes = n => (n < 1000 ? `${n} B` : size(n))
const pct = computed(() => Math.round((p.job.progress?.percent || 0) * 100))
</script>

<template>
  <div class="stack tight">
    <div>{{ job.step }}<span v-if="job.progress?.total" class="soft">, {{ size(job.progress.done) }} of {{ size(job.progress.total) }}</span></div>
    <div class="row">
      <div class="bar" role="progressbar" aria-label="Progress" :aria-valuenow="pct" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: `round(down, ${pct}%, 1ch)` }" /></div>
      <span style="width: 4ch; text-align: right">{{ pct }}%</span>
      <button v-if="job.status === 'running' && !['delete', 'check'].includes(job.type)" class="danger" @click="act('stop', { id: job.id })">Stop</button>
    </div>
    <details>
      <summary :data-key="first ? 'd' : undefined">Details</summary>
      <template v-if="job.current?.length">
        <h3>Copying now</h3>
        <div v-for="f in job.current" :key="f" class="path going">{{ f }}</div>
      </template>
      <template v-if="job.files">
        <h3>Copied files</h3>
        <p class="soft">{{ job.files.new }} new, {{ job.files.modified }} changed{{ job.files.new + job.files.modified > job.files.list.length ? `. The last ${job.files.list.length}:` : '' }}</p>
        <div class="log">
          <div v-for="f in job.files.list" :key="f.n" class="file"><span class="path">{{ f.path }}</span><span class="soft">{{ f.how === 'new' ? 'new' : 'changed' }}, {{ bytes(f.size) }}</span></div>
        </div>
      </template>
      <h3 v-if="job.files || job.current?.length">Steps</h3>
      <div class="log"><div v-for="(l, i) in job.log" :key="i" :class="{ warn: l.kind === 'warn', bad: l.kind === 'error' }">{{ l.text }}</div></div>
    </details>
  </div>
</template>
