<script setup>
import { ref } from 'vue'
import { store, act, size } from './api.js'
const storage = ref(store.data.storage), token = ref(''), username = ref(store.data.telegram?.username || ''), passwords = ref(null)
</script>

<template>
  <div class="page two">
    <div class="col">
      <section class="box fill">
        <h2>Backup passwords</h2>
        <div class="body stack">
          <p>Without its password, a backup cannot be opened. Save these in your password manager now, and again when you add a server.</p>
          <div v-if="passwords" class="stack tight"><div v-for="p in passwords" :key="p.name" class="row"><strong>{{ p.name }}</strong><span class="path">{{ p.password }}</span></div></div>
          <div><button @click="passwords ? (passwords = null) : act('passwords').then(r => passwords = r)">{{ passwords ? 'Hide passwords' : 'Show passwords' }}</button></div>
        </div>
      </section>
      <form class="box fill" @submit.prevent="act('storage', { path: storage.trim() }, 'Storage folder saved')">
        <h2>Storage on this computer</h2>
        <div class="body stack">
          <div class="row"><input v-model="storage" class="grow" aria-label="Storage folder" required><button>Save</button></div>
          <p class="soft">{{ size(store.data.space.free) }} free of {{ size(store.data.space.total) }}<template v-if="store.data.space.perDay">. Backups grow about {{ size(store.data.space.perDay) }} a day</template>. When you change the folder, move the old backups there yourself.</p>
        </div>
      </form>
    </div>
    <form class="box fill" @submit.prevent="act('telegram', { token: token.trim(), username: username.trim() }, 'Telegram saved').then(ok => { if (ok) token = '' })">
      <h2>Alerts</h2>
      <div class="body stack">
        <p>When a backup fails you get a desktop message. Add a Telegram bot to get it on your phone too, also when this computer is off.</p>
        <div class="fields">
          <label for="token">Bot token</label><input id="token" v-model="token" type="password" autocomplete="off" :placeholder="store.data.telegram ? 'Saved' : 'From @BotFather'" :required="!store.data.telegram">
          <label for="username">Your username</label>
          <div class="stack tight"><input id="username" v-model="username" placeholder="@myname" autocomplete="off" required><p class="soft">First open your bot in Telegram and press Start. Telegram does not let a bot write to you before that.</p></div>
        </div>
        <div class="row"><button>Save Telegram</button><button v-if="store.data.telegram" type="button" class="danger" @click="act('telegram/remove', {}, 'Telegram removed').then(() => username = '')">Remove</button><button type="button" @click="act('test-alert', {}, 'Test alert sent')">Send a test alert</button></div>
        <p class="soft">The bot token is also stored on servers that back up to another server, so they can write to you themselves.</p>
      </div>
    </form>
  </div>
</template>
