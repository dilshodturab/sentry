<script setup>
import { reactive, ref, computed } from 'vue'
import { store, act, call, confirm, toast } from './api.js'
import FolderPicker from './FolderPicker.vue'

const props = defineProps({ s: Object }), emit = defineEmits(['close'])
const s = props.s, isList = Array.isArray(s.postgres)
const m = /^every (\w+) (\S+)$/.exec(s.schedule)
const f = reactive({
  to: [...s.to], folders: [...s.folders], skip: s.skip.join(', '), mongodb: s.mongodb, mongoMaxLock: String(s.mongoMaxLock),
  postgres: isList ? 'list' : s.postgres, dbs: isList ? s.postgres.join(', ') : '', day: m ? m[1] : 'off', time: m ? m[2].padStart(5, '0') : '03:00',
})
const mongoUri = ref(''), saving = ref(false), found = ref(null), extra = ref('')
const others = computed(() => store.data.servers.map(x => x.name).filter(n => n !== s.name))
const DAYS = ['day', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const list = t => t.split(',').map(x => x.trim()).filter(Boolean)
const look = () => call('look', { server: s.name }).then(r => { found.value = r }).catch(e => { found.value = { error: e.message } })
look()
async function changeAccess() {
  if (await act('sudo/forget', { host: s.name })) { found.value = null; await call('sudo/ask', { host: s.name }).catch(() => {}); await look() }
}

function addFolder() { const p = extra.value.trim().replace(/(.)\/+$/, '$1'); if (p && !f.folders.includes(p)) f.folders.push(p); extra.value = '' }
// Only what changed, so the server keeps using the defaults for the rest.
const changes = computed(() => {
  const now = {
    to: f.to, folders: f.folders, skip: list(f.skip), mongodb: f.mongodb, mongoMaxLock: f.mongoMaxLock,
    postgres: f.postgres === 'list' ? list(f.dbs) : f.postgres, schedule: f.day === 'off' ? 'off' : `every ${f.day} ${f.time}`,
  }
  const was = { ...s, mongoMaxLock: String(s.mongoMaxLock), schedule: m ? `every ${m[1]} ${m[2].padStart(5, '0')}` : s.schedule }
  return Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k])))
})
const changed = computed(() => Object.keys(changes.value).length > 0 || !!mongoUri.value || !!extra.value.trim())
async function save() {
  addFolder() // a path that was typed but not added yet
  saving.value = true
  try {
    if (mongoUri.value) await call('mongo-login', { server: s.name, uri: mongoUri.value.trim() })
    if (await act('settings', { server: s.name, changes: changes.value }, 'Settings saved')) emit('close')
  } catch (e) { toast(e.message, true) } finally { saving.value = false }
}
async function cancel() {
  if (!changed.value || await confirm({ title: 'Leave without saving?', text: `Your changes to ${s.name} will be lost.`, yes: 'Leave', no: 'Keep editing' })) emit('close')
}
async function check() { for (const to of s.to) if (!await act('check', { server: s.name, to }, 'Check started')) return; if (!changed.value) emit('close') }
async function remove() {
  if (await confirm({ title: `Remove ${s.name} from the app?`, text: 'Its backups stay on the disk.', yes: 'Remove' }) && await act('servers/remove', { name: s.name }, `${s.name} removed`)) emit('close')
}
</script>

<template>
  <form class="stack" @submit.prevent="save">
    <p v-if="found?.error" class="note bad">{{ found.error }}</p>
    <div class="split">
    <div class="fields">
      <span class="label">Folders</span>
      <div class="stack tight">
        <div v-for="p in f.folders" :key="p" class="row"><span class="path grow">{{ p }}</span><button type="button" class="link" :aria-label="`Remove ${p}`" @click="f.folders = f.folders.filter(x => x !== p)">Remove</button></div>
        <p v-if="!f.folders.length" class="note warn">No folders are chosen.</p>
        <FolderPicker v-model="f.folders" :server="s.name" />
        <div class="row"><input v-model="extra" class="grow" placeholder="Tick folders above, or type a path: /var/www" aria-label="Folder path" @keydown.enter.prevent="addFolder"><button v-if="extra.trim()" type="button" @click="addFolder">Add</button></div>
        <p class="soft">Services, timers, the crontab and the list of programs are always saved too.</p>
      </div>

      <label :for="s.name + 'skip'">Skip</label>
      <div class="stack tight"><input :id="s.name + 'skip'" v-model="f.skip"><p class="soft">Folder or file names that are left out, with commas between them.</p></div>
    </div>

    <div class="fields">
      <label :for="s.name + 'mongo'">MongoDB</label>
      <div class="stack tight">
        <select :id="s.name + 'mongo'" v-model="f.mongodb">
          <option value="off">Do not back up</option>
          <option value="lock">Back up, lock writes for a short time (sites keep reading)</option>
          <option value="stop">Back up, stop MongoDB during the last copy</option>
        </select>
        <p v-if="found?.mongodb && f.mongodb === 'off'" class="note warn">Found on this server, but it is not backed up.</p>
        <p v-else-if="found?.mongodb === false" class="soft">Not found on this server.</p>
        <template v-if="f.mongodb === 'lock'">
          <label class="soft" :for="s.name + 'uri'">Login of a MongoDB user with the hostManager role{{ s.mongoUri ? ' (saved; fill in only to change it)' : '' }}</label>
          <input :id="s.name + 'uri'" v-model="mongoUri" type="password" autocomplete="off" placeholder="mongodb://backup:PASSWORD@127.0.0.1:27017/admin?directConnection=true">
          <label class="row soft">Always unlock after <input v-model="f.mongoMaxLock" style="width: 8ch"></label>
        </template>
      </div>

      <label :for="s.name + 'pg'">PostgreSQL</label>
      <div class="stack tight">
        <select :id="s.name + 'pg'" v-model="f.postgres"><option value="off">Do not back up</option><option value="all">Back up all databases</option><option value="list">Back up only these databases</option></select>
        <input v-if="f.postgres === 'list'" v-model="f.dbs" placeholder="shop, users" aria-label="Databases">
        <p v-if="found?.postgres && f.postgres === 'off'" class="note warn">Found on this server, but it is not backed up.</p>
        <p v-else-if="found?.postgres === false" class="soft">Not found on this server.</p>
      </div>

      <label :for="s.name + 'day'">Schedule</label>
      <div class="row">
        <select :id="s.name + 'day'" v-model="f.day" style="width: auto"><option value="off">No schedule</option><option v-for="x in DAYS" :key="x" :value="x">Every {{ x }}</option></select>
        <input v-if="f.day !== 'off'" v-model="f.time" type="time" required aria-label="Time" style="width: auto">
      </div>

      <span class="label">Keep backups on</span>
      <div>
        <label class="check"><input v-model="f.to" type="checkbox" value="local"> This computer</label>
        <label v-for="o in others" :key="o" class="check"><input v-model="f.to" type="checkbox" :value="o"> {{ o }}</label>
        <p v-if="!f.to.length" class="note warn">Choose at least one place.</p>
      </div>

      <span class="label">Login</span>
      <div class="row">
        <span v-if="!found" class="soft" role="status"><span class="spinner" /> Checking…</span>
        <template v-else-if="found.access">
          <span class="grow">
            <template v-if="found.access.mode === 'root'">As root, so it can read everything.</template>
            <template v-else-if="found.access.mode === 'sudo'">As {{ found.access.user }} with sudo, so it can read everything.</template>
            <template v-else-if="found.access.mode === 'locked'">As {{ found.access.user }}. The sudo password is needed to read every folder.</template>
            <template v-else>As {{ found.access.user }} without sudo. <span class="warn">Folders of other users are not backed up.</span></template>
          </span>
          <button v-if="found.access.mode !== 'root'" type="button" @click="changeAccess">{{ found.access.mode === 'locked' ? 'Type password' : found.access.remembered ? 'Change password' : 'Check again' }}</button>
        </template>
        <span v-else class="soft">Not known, because the server did not answer.</span>
      </div>

      <span class="label">More</span>
      <div class="row"><button type="button" @click="check">Check backups for damage</button><button type="button" class="danger" @click="remove">Remove server</button></div>
    </div>
    </div>
    <div class="row savebar">
      <button class="go" :disabled="saving || !changed || !f.to.length">{{ saving ? 'Saving…' : 'Save' }}</button><button type="button" data-key="Escape" @click="cancel">{{ changed ? 'Cancel' : 'Back' }}</button>
      <span v-if="changed" class="warn">Not saved yet</span>
    </div>
  </form>
</template>
