<script setup>
import { reactive } from 'vue'
import { call } from './api.js'
import FolderNode from './FolderNode.vue'
const props = defineProps({ server: String }), chosen = defineModel()
const node = (path, more) => ({ path, open: false, loading: false, error: '', items: null, ...more })
const root = reactive(node(''))
async function load(n) {
  n.loading = true; n.error = ''
  try { n.items = (await call('folders', { server: props.server, path: n.path || '/' })).map(i => node(`${n.path}/${i.name}`, i)) } catch (e) { n.error = e.message } finally { n.loading = false }
}
load(root)
function toggle(path, on) {
  // A ticked folder already holds everything below it.
  chosen.value = on ? [...chosen.value.filter(f => !f.startsWith(path + '/')), path] : chosen.value.filter(f => f !== path)
}
</script>

<template>
  <div class="tree">
    <p v-if="root.loading" class="soft small" role="status"><span class="spinner" /> Loading folders…</p>
    <p v-else-if="root.error" class="bad small">{{ root.error }} <button type="button" class="link small" @click="load(root)">Try again</button></p>
    <FolderNode v-else-if="root.items" :items="root.items" :chosen="chosen" @toggle="toggle" @open="load" />
  </div>
</template>
