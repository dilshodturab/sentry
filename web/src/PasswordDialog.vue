<script setup>
import { ref } from 'vue'
import { store, post } from './api.js'
import Popup from './Popup.vue'
const a = store.ask, password = ref(''), remember = ref(false), busy = ref(false), error = ref(a.wrong ? 'The saved password was not accepted. Type it again.' : '')
async function send(path, body) {
  busy.value = true; error.value = ''
  try { await post(path, { host: a.host, ...body }); a.done(true) } catch (e) { error.value = e.message; busy.value = false }
}
</script>

<template>
  <Popup :title="`Password for ${a.host}`" @close="a.done(false)">
    <form class="stack" @submit.prevent="send('sudo', { password, remember })">
      <p>You log in there as <strong>{{ a.user }}</strong>, who may not read every folder. Type the password that sudo asks {{ a.user }} for.</p>
      <input v-model="password" type="password" autocomplete="off" aria-label="Password" autofocus required>
      <label class="check"><input v-model="remember" type="checkbox"> Remember on this computer</label>
      <p class="soft">Backups by schedule need this. If you do not tick it, the app forgets the password when it stops.</p>
      <p v-if="error" class="note bad" role="alert">{{ error }}</p>
      <div class="row">
        <button class="go" :disabled="busy || !password"><span v-if="busy" class="spinner" /> {{ busy ? 'Checking…' : 'Continue' }}</button>
        <button type="button" data-key="Escape" :disabled="busy" @click="a.done(false)">Cancel</button>
      </div>
      <button type="button" class="link" :disabled="busy" @click="send('sudo/skip')">Continue without the password. Folders {{ a.user }} may not read are left out.</button>
    </form>
  </Popup>
</template>
