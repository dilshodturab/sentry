<script setup>
import { computed } from 'vue'
import { store, place, size } from './api.js'
const props = defineProps({ s: Object })
const space = computed(() => store.data.space)
const used = computed(() => Math.round((1 - space.value.free / space.value.total) * 100) || 0)
const days = computed(() => { const n = space.value.daysLeft; return n === null ? '' : n > 730 ? 'Enough for years of backups.' : `Enough for about ${n} days of backups.` })
const pg = computed(() => { const p = props.s.postgres; return p === 'off' ? 'not backed up' : p === 'all' ? 'all databases' : p.join(', ') })
</script>

<template>
  <section class="box fill info">
    <h2>What is backed up</h2>
    <dl class="body">
      <dt>Folders</dt><dd><div v-for="f in s.folders" :key="f">{{ f }}</div><span v-if="!s.folders.length" class="warn">none</span></dd>
      <template v-if="s.skip.length"><dt>Without</dt><dd>{{ s.skip.join(', ') }}</dd></template>
      <dt>MongoDB</dt><dd>{{ { off: 'not backed up', lock: 'yes, locks writes for a short time', stop: 'yes, stops for the last copy' }[s.mongodb] }}</dd>
      <dt>PostgreSQL</dt><dd>{{ pg }}</dd>
      <dt>Schedule</dt><dd>{{ s.schedule === 'off' ? 'none, only when you start it' : s.schedule }}</dd>
      <dt>Kept on</dt><dd>{{ s.to.map(place).join(', ') }}</dd>
    </dl>
  </section>
  <section class="box disk">
    <h2>Backup disk</h2>
    <div>
      <div class="row"><div class="bar" role="meter" aria-label="Used space" :aria-valuenow="used" aria-valuemin="0" aria-valuemax="100"><i :class="{ low: space.low }" :style="{ width: `round(down, ${used}%, 1ch)` }" /></div><span>{{ used }}% full</span></div>
      <p>{{ size(space.free) }} free of {{ size(space.total) }}. {{ days }}</p>
      <p class="soft path">{{ store.data.storage }}</p>
    </div>
  </section>
</template>
