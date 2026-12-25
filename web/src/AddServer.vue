<script setup>
import { ref, computed } from 'vue'
import { store, load, post } from './api.js'
import Popup from './Popup.vue'
const emit = defineEmits(['close', 'added'])
const name = ref(''), hosts = ref(null), error = ref('')
post('ssh-hosts').then(h => { hosts.value = h }).catch(e => { hosts.value = []; error.value = e.message })
const free = computed(() => (hosts.value || []).filter(h => !store.data.servers.some(s => s.name === h)))
const shown = computed(() => free.value.filter(h => h.toLowerCase().includes(name.value.trim().toLowerCase())))
async function add(n) {
  error.value = ''
  try { await post('servers', { name: n }) } catch (e) { error.value = e.message; return }
  await load(); emit('added', n)
}
// Enter takes the only match, so a few letters are enough.
const submit = () => add(shown.value.length === 1 ? shown.value[0] : name.value.trim())
</script>

<template>
  <Popup title="Add a server" @close="emit('close')">
    <form class="stack" @submit.prevent="submit">
      <p v-if="!hosts" class="soft" role="status"><span class="spinner" /> Reading your SSH config…</p>
      <p v-else-if="!free.length" class="soft">{{ hosts.length ? 'All servers of your SSH config are added already.' : 'Your SSH config (~/.ssh/config) has no servers yet. Add one there first.' }}</p>
      <p v-else>Choose one from your SSH config:</p>
      <input v-model="name" autofocus autocomplete="off" placeholder="Type to search" aria-label="Server name">
      <div v-if="shown.length" class="rows log" data-rows><button v-for="h in shown" :key="h" type="button" data-row @click="add(h)">{{ h }}</button></div>
      <p v-if="error" class="note bad" role="alert">{{ error }}</p>
      <p class="soft">"ssh NAME" must work without a password question.</p>
      <div class="row"><button class="go" :disabled="!name.trim()">Add</button><button type="button" data-key="Escape" @click="emit('close')">Cancel</button></div>
    </form>
  </Popup>
</template>
