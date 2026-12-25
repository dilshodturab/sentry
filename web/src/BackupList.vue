<script setup>
import { ref, computed, watch } from 'vue'
import { act, place, when, size } from './api.js'
const props = defineProps({ server: String, p: Object, busy: Boolean })
const chosen = ref([]), sure = ref(false)
const rows = computed(() => [...props.p.runs, ...props.p.unfinished.map(r => ({ ...r, bad: true }))].sort((a, b) => new Date(b.time) - new Date(a.time)))
watch(rows, r => { chosen.value = chosen.value.filter(id => r.some(x => x.id === id)) })
watch(chosen, () => { sure.value = false })
const has = r => [r.has.files && 'Files', r.has.mongodb && 'MongoDB', r.has.postgres.length && 'PostgreSQL'].filter(Boolean).join(', ')
const allGood = computed(() => props.p.runs.length > 0 && props.p.runs.every(r => chosen.value.includes(r.id)))
const n = computed(() => `${chosen.value.length} ${chosen.value.length === 1 ? 'backup' : 'backups'}`)
async function remove() { if (await act('delete', { server: props.server, to: props.p.to, runs: chosen.value }, 'Deleting started')) chosen.value = [] }
</script>

<template>
  <div class="stack">
    <div class="table">
      <table>
        <thead><tr><th><span class="hidden">Choose</span></th><th>Date</th><th>What</th><th>Size</th><th>New data</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id">
            <td><input v-model="chosen" type="checkbox" :value="r.id" :aria-label="when(r.time)"></td>
            <td class="num">{{ when(r.time) }}</td>
            <td>{{ has(r) }}<span v-if="r.bad" class="warn"> Not finished, cannot be restored</span></td>
            <td class="num">{{ size(r.bytes) }}</td><td class="num">{{ size(r.added) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="soft small">Backups stay until you delete them here. Deleting one never damages the others, and it frees only the data that no other backup uses.</p>
    <div v-if="sure" class="note bad stack tight">
      <p><strong>Delete {{ n }} of {{ server }} from {{ place(p.to) }}?</strong> This cannot be undone.<template v-if="allGood"> <strong>No good backup will be left there.</strong></template></p>
      <div class="row"><button class="danger" :disabled="busy" @click="remove">Yes, delete {{ n }}</button><button @click="sure = false">Cancel</button></div>
    </div>
    <div v-else><button class="danger" :disabled="!chosen.length || busy" @click="sure = true">{{ chosen.length ? `Delete ${n}` : 'Delete chosen backups' }}</button></div>
  </div>
</template>
