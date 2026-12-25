<script setup>
import { ref, onMounted } from 'vue'
import { store, post } from './api.js'
const a = store.ask, box = ref(null), password = ref(''), remember = ref(false), busy = ref(false), error = ref(a.wrong ? 'The saved password was not accepted. Type it again.' : '')
onMounted(() => box.value.showModal())
async function send(path, body) {
  busy.value = true; error.value = ''
  try { await post(path, { host: a.host, ...body }); a.done(true) } catch (e) { error.value = e.message; busy.value = false }
}
</script>

<template>
  <dialog ref="box" class="panel" aria-labelledby="pw-title" @cancel.prevent="a.done(false)">
    <form class="stack" @submit.prevent="send('sudo', { password, remember })">
      <h2 id="pw-title">Password for {{ a.host }}</h2>
      <p>You log in there as <strong>{{ a.user }}</strong>, who may not read every folder. Type the password that <span class="mono">sudo</span> asks {{ a.user }} for.</p>
      <input v-model="password" type="password" autocomplete="off" aria-label="Password" autofocus required>
      <label class="check"><input v-model="remember" type="checkbox"> Remember on this computer</label>
      <p class="soft small">Backups by schedule need this. If you do not tick it, the app forgets the password when it stops.</p>
      <p v-if="error" class="note bad small" role="alert">{{ error }}</p>
      <div class="row">
        <button class="go" :disabled="busy || !password"><span v-if="busy" class="spinner" />{{ busy ? 'Checking…' : 'Continue' }}</button>
        <button type="button" :disabled="busy" @click="a.done(false)">Cancel</button>
        <span class="grow" />
        <button type="button" class="link small" :disabled="busy" @click="send('sudo/skip')">Go on without it</button>
      </div>
    </form>
  </dialog>
</template>
