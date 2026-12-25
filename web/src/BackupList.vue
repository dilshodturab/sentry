<script setup>
import { ref, computed, watch } from 'vue'
import { act, confirm, has, place, when, size } from './api.js'
const props = defineProps({ s: Object, busy: Boolean }), emit = defineEmits(['restore', 'choose'])
const ticked = ref([]), chosen = ref(''), at = ref(0), opening = ref(false)

const rows = computed(() => props.s.places.flatMap(p => [...p.runs, ...p.unfinished.map(r => ({ ...r, bad: true }))].map(r => ({ ...r, to: p.to })))
  .sort((a, b) => new Date(b.time) - new Date(a.time)))
const many = computed(() => props.s.places.length > 1)
// When the chosen backup is deleted, the one that takes its place in the list is chosen.
const cur = computed(() => rows.value.find(r => r.id === chosen.value) || rows.value[Math.min(at.value, rows.value.length - 1)])
watch(cur, r => emit('choose', r), { immediate: true })
watch(rows, r => { ticked.value = ticked.value.filter(id => r.some(x => x.id === id)) })
function choose(r) { chosen.value = r.id; at.value = rows.value.indexOf(r) }
function tick(r) { ticked.value = ticked.value.includes(r.id) ? ticked.value.filter(id => id !== r.id) : [...ticked.value, r.id] }
const count = n => `${n} ${n === 1 ? 'backup' : 'backups'}`

async function open(r) {
  if (r.bad || opening.value) return
  opening.value = true; await act('open', { server: props.s.name, to: r.to, run: r.id }); opening.value = false
}
async function remove() {
  const list = ticked.value.length ? rows.value.filter(r => ticked.value.includes(r.id)) : [cur.value], ids = list.map(r => r.id)
  const left = rows.value.some(r => !r.bad && !ids.includes(r.id))
  const ok = await confirm({
    title: `Delete ${count(list.length)} of ${props.s.name}?`, list: list.map(r => `${when(r.time)}, ${size(r.bytes)}${many.value ? `, on ${place(r.to)}` : ''}`),
    warn: left ? '' : 'No good backup of this server will be left.', text: `This cannot be undone.${rows.value.length > list.length ? ' The other backups stay complete.' : ''}`, yes: 'Delete',
  })
  if (!ok) return
  for (const to of new Set(list.map(r => r.to))) await act('delete', { server: props.s.name, to, runs: list.filter(r => r.to === to).map(r => r.id) })
  ticked.value = []
}
</script>

<template>
  <p v-if="!rows.length" class="soft">{{ busy ? 'This is where the backup will be listed when it is finished.' : s.places.some(p => p.loaded || p.last) ? 'No backups yet. Press Back up now to make the first one.' : 'Reading backups…' }}</p>
  <div v-else class="listing">
    <div class="table list">
      <table>
        <thead><tr><th><span class="hidden">Tick</span></th><th>Backup</th><th>What</th><th v-if="many">Kept on</th><th>Size</th><th>New data</th></tr></thead>
        <tbody data-rows>
          <tr v-for="r in rows" :key="r.id" data-row :tabindex="r === cur ? 0 : -1" :aria-selected="r === cur" @focusin="choose(r)" @click="choose(r)" @dblclick="open(r)" @keydown.space.self.prevent="tick(r)" @keydown.enter.self="open(r)">
            <td><input v-model="ticked" type="checkbox" tabindex="-1" :value="r.id" :aria-label="`Tick ${when(r.time)}`"></td>
            <td class="num">{{ when(r.time) }}</td>
            <td><span v-if="r.bad" class="warn">not finished, cannot be restored</span><template v-else>{{ has(r) }}</template></td>
            <td v-if="many">{{ place(r.to) }}</td><td class="num">{{ size(r.bytes) }}</td><td class="num">{{ size(r.added) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="ticked.length" class="row actions">
      <span>{{ count(ticked.length) }} ticked:</span>
      <button class="danger" data-key="x" :disabled="busy" @click="remove">Delete</button><button data-key="Escape" @click="ticked = []">Untick</button>
    </div>
    <div v-else class="row actions">
      <span>{{ when(cur.time) }}:</span>
      <button data-key="r" :disabled="cur.bad" @click="emit('restore', cur)">Restore</button>
      <button data-key="o" :disabled="cur.bad || opening" @click="open(cur)">{{ opening ? 'Opening…' : 'Open in file manager' }}</button>
      <button class="danger" data-key="x" :disabled="busy" @click="remove">Delete</button>
    </div>
    <template v-for="p in s.places" :key="p.to">
      <div v-if="p.open" class="row"><span class="grow path soft">Open as read-only folders in <span class="going">{{ p.open }}</span></span><button data-key="c" @click="act('close', { server: s.name, to: p.to })">Close folders</button></div>
    </template>
  </div>
</template>
