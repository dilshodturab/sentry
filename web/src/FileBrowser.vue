<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { call, size } from './api.js'
// The folders and files in one backup. model: the chosen file or folder.
const props = defineProps({ server: String, run: Object }), chosen = defineModel({ default: '' })
const path = ref(''), items = ref(null), error = ref(''), box = ref(null), seen = new Map()
const top = computed(() => (props.run.folders || []).map(p => ({ name: p, path: p, type: 'dir' })))
const rows = computed(() => (path.value ? items.value : top.value))
const up = computed(() => (props.run.folders?.includes(path.value) ? '' : path.value.slice(0, path.value.lastIndexOf('/'))))

async function open(p) {
  const byKey = box.value?.contains(document.activeElement)
  chosen.value = p; path.value = p; error.value = ''; items.value = seen.get(p) || null
  if (p && !items.value) {
    try { seen.set(p, await call('browse', { server: props.server, to: props.run.to, run: props.run.id, path: p })) } catch (e) { if (path.value === p) error.value = e.message; return }
    if (path.value !== p) return // the person went on while this was loading
    items.value = seen.get(p)
  }
  if (byKey) { await nextTick(); box.value?.querySelector('[data-row]')?.focus() }
}
watch(() => props.run.id, () => { seen.clear(); open('') })
</script>

<template>
  <div ref="box" class="rows" data-rows>
    <button v-if="path" type="button" data-row @click="open(up)">../ <span class="soft">{{ path }}</span></button>
    <p v-if="error" class="bad">{{ error }} <button type="button" class="link" @click="open(path)">Try again</button></p>
    <p v-else-if="!rows" class="soft" role="status"><span class="spinner" /> Loading…</p>
    <p v-else-if="!rows.length" class="soft">{{ path ? 'This folder is empty' : 'No folders in this backup' }}</p>
    <button v-for="i in rows || []" :key="i.path" type="button" data-row :aria-current="chosen === i.path" @click="i.type === 'dir' ? open(i.path) : (chosen = i.path)"><span v-if="i.type === 'dir'" class="going">{{ i.name.replace(/\/$/, '') }}/</span><span v-else class="file"><span class="path">{{ i.name }}</span><span class="soft">{{ size(i.size) }}</span></span></button>
  </div>
</template>
