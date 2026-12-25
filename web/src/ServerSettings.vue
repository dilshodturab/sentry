<script setup>
import { reactive, ref, computed } from 'vue'
import { store, act, call, toast } from './api.js'
import FolderPicker from './FolderPicker.vue'

const props = defineProps({ s: Object }), emit = defineEmits(['close'])
const s = props.s, isList = Array.isArray(s.postgres)
const m = /^every (\w+) (\S+)$/.exec(s.schedule)
const f = reactive({
  to: [...s.to], folders: [...s.folders], skip: s.skip.join(', '), mongodb: s.mongodb, mongoMaxLock: String(s.mongoMaxLock),
  postgres: isList ? 'list' : s.postgres, dbs: isList ? s.postgres.join(', ') : '', day: m ? m[1] : 'off', time: m ? m[2].padStart(5, '0') : '03:00',
})
const picker = ref(false), mongoUri = ref(''), saving = ref(false), found = ref(null), extra = ref('')
const others = computed(() => store.data.servers.map(x => x.name).filter(n => n !== s.name))
const DAYS = ['day', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const list = t => t.split(',').map(x => x.trim()).filter(Boolean)
const look = () => call('look', { server: s.name }).then(r => { found.value = r }).catch(e => { found.value = { error: e.message } })
look()
async function changeAccess() {
  if (await act('sudo/forget', { host: s.name })) { found.value = null; await call('sudo/ask', { host: s.name }).catch(() => {}); await look() }
}

function addFolder() { const p = extra.value.trim().replace(/\/+$/, ''); if (p && !f.folders.includes(p)) f.folders.push(p); extra.value = '' }
async function save() {
  const now = {
    to: f.to, folders: f.folders, skip: list(f.skip), mongodb: f.mongodb, mongoMaxLock: f.mongoMaxLock,
    postgres: f.postgres === 'list' ? list(f.dbs) : f.postgres, schedule: f.day === 'off' ? 'off' : `every ${f.day} ${f.time}`,
  }
  // Save only what changed, so the server keeps using the defaults for the rest.
  const changes = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(k === 'mongoMaxLock' ? String(s[k]) : s[k])))
  saving.value = true
  try {
    if (mongoUri.value) await call('mongo-login', { server: s.name, uri: mongoUri.value.trim() })
    if (await act('settings', { server: s.name, changes }, 'Settings saved')) emit('close')
  } catch (e) { toast(e.message, true) } finally { saving.value = false }
}
async function remove() {
  if (confirm(`Remove ${s.name} from the app? Its backups stay on the disk.`)) await act('servers/remove', { name: s.name }, 'Server removed')
}
</script>

<template>
  <form class="stack" @submit.prevent="save">
    <p v-if="found?.error" class="note bad small">{{ found.error }}</p>
    <div class="fields">
      <span class="label">Keep backups on</span>
      <div>
        <label class="check"><input v-model="f.to" type="checkbox" value="local"> This computer</label>
        <label v-for="o in others" :key="o" class="check"><input v-model="f.to" type="checkbox" :value="o"> {{ o }}</label>
      </div>

      <span class="label">Access</span>
      <div class="row" style="padding-top: 7px">
        <span v-if="!found" class="soft"><span class="spinner" /> Checking…</span>
        <template v-else-if="found.access">
          <span class="grow">
            <template v-if="found.access.mode === 'root'">Logs in as root, so it can read everything.</template>
            <template v-else-if="found.access.mode === 'sudo'">Logs in as {{ found.access.user }} and uses sudo, so it can read everything.</template>
            <template v-else-if="found.access.mode === 'locked'">Logs in as {{ found.access.user }}. The sudo password is needed to read every folder.</template>
            <template v-else>Logs in as {{ found.access.user }} without sudo. <span class="warn">Folders of other users are not backed up.</span></template>
          </span>
          <button v-if="found.access.mode !== 'root'" type="button" class="small" @click="changeAccess">{{ found.access.mode === 'locked' ? 'Type password' : found.access.remembered ? 'Change password' : 'Check again' }}</button>
        </template>
        <span v-else class="soft">Not known, because the server did not answer.</span>
      </div>

      <span class="label">Folders</span>
      <div class="stack tight">
        <div v-for="p in f.folders" :key="p" class="row"><span class="mono grow">{{ p }}</span><button type="button" class="link small" @click="f.folders = f.folders.filter(x => x !== p)">Remove</button></div>
        <div class="row"><input v-model="extra" class="grow mono" placeholder="/another/folder" aria-label="Folder path" @keydown.enter.prevent="addFolder"><button type="button" @click="addFolder">Add</button><button type="button" :aria-expanded="picker" @click="picker = !picker">{{ picker ? 'Hide server folders' : 'Choose on the server' }}</button></div>
        <FolderPicker v-if="picker" v-model="f.folders" :server="s.name" />
        <p class="soft small">Services, timers, the crontab, mongod.conf and the list of programs are always saved too.</p>
      </div>

      <label :for="s.name + 'skip'">Skip</label>
      <input :id="s.name + 'skip'" v-model="f.skip">

      <label :for="s.name + 'mongo'">MongoDB<span v-if="found?.mongodb" class="soft small"> · found</span></label>
      <div class="stack tight">
        <select :id="s.name + 'mongo'" v-model="f.mongodb">
          <option value="off">Do not back up</option>
          <option value="lock">Lock writes for a short time (sites keep reading)</option>
          <option value="stop">Stop MongoDB during the last copy</option>
        </select>
        <template v-if="f.mongodb === 'lock'">
          <label class="small soft" :for="s.name + 'uri'">Login of a MongoDB user with the hostManager role{{ s.mongoUri ? ' (saved; fill in only to change it)' : '' }}</label>
          <input :id="s.name + 'uri'" v-model="mongoUri" type="password" autocomplete="off" placeholder="mongodb://backup:PASSWORD@127.0.0.1:27017/admin?directConnection=true">
          <label class="row small soft">Always unlock after <input v-model="f.mongoMaxLock" style="width: 80px"></label>
        </template>
      </div>

      <label :for="s.name + 'pg'">PostgreSQL<span v-if="found?.postgres" class="soft small"> · found</span></label>
      <div class="stack tight">
        <select :id="s.name + 'pg'" v-model="f.postgres"><option value="off">Do not back up</option><option value="all">All databases</option><option value="list">Only these databases</option></select>
        <input v-if="f.postgres === 'list'" v-model="f.dbs" placeholder="shop, users" aria-label="Databases">
      </div>

      <label :for="s.name + 'day'">Schedule</label>
      <div class="row">
        <select :id="s.name + 'day'" v-model="f.day" style="width: auto"><option value="off">Only when I click</option><option v-for="x in DAYS" :key="x" :value="x">Every {{ x }}</option></select>
        <input v-if="f.day !== 'off'" v-model="f.time" type="time" required aria-label="Time" style="width: auto">
      </div>
    </div>
    <div class="row">
      <button class="go" :disabled="saving">Save</button><button type="button" @click="emit('close')">Cancel</button>
      <span class="grow" />
      <button v-for="t in s.to" :key="t" type="button" @click="act('check', { server: s.name, to: t }, 'Check started. See History for the result.')">Check backups{{ s.to.length > 1 ? ` on ${t === 'local' ? 'this computer' : t}` : '' }}</button>
      <button type="button" class="danger" @click="remove">Remove server</button>
    </div>
  </form>
</template>
