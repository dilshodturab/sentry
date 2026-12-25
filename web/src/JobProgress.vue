<script setup>
import { computed } from 'vue'
import { act, size } from './api.js'
const p = defineProps({ job: Object })
const bytes = n => (n < 1000 ? `${n} B` : size(n))
const pct = computed(() => Math.round((p.job.progress?.percent || 0) * 100))
</script>

<template>
  <div class="stack tight">
    <div class="row">
      <span class="grow">{{ job.step }}<span v-if="job.progress?.total" class="soft"> · {{ size(job.progress.done) }} of {{ size(job.progress.total) }}</span></span>
      <button v-if="job.status === 'running' && !['delete', 'check'].includes(job.type)" class="danger" @click="act('stop', { id: job.id })">Stop</button>
    </div>
    <div class="bar" role="progressbar" :aria-valuenow="pct" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: pct + '%' }" /></div>
    <details>
      <summary>Details</summary>
      <div v-if="job.current?.length" class="small" style="margin-top: 6px">
        <strong>Copying now</strong>
        <div v-for="f in job.current" :key="f" class="mono">{{ f }}</div>
      </div>
      <div v-if="job.files" class="small" style="margin-top: 6px">
        <strong>Copied files</strong> <span class="soft">{{ job.files.new }} new, {{ job.files.modified }} changed{{ job.files.new + job.files.modified > job.files.list.length ? `. The last ${job.files.list.length}:` : '' }}</span>
        <div class="log">
          <div v-for="f in job.files.list" :key="f.n" class="file"><span class="mono">{{ f.path }}</span><span class="soft">{{ f.how === 'new' ? 'new' : 'changed' }}, {{ bytes(f.size) }}</span></div>
        </div>
      </div>
      <strong v-if="job.files || job.current?.length" class="small" style="display: block; margin-top: 6px">Steps</strong>
      <div class="log small"><div v-for="(l, i) in job.log" :key="i" :class="{ warn: l.kind === 'warn', bad: l.kind === 'error' }">{{ l.text }}</div></div>
    </details>
  </div>
</template>
