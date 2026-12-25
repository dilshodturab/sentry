import { reactive } from 'vue'

export const store = reactive({ data: null, offline: false, toast: null, ask: null })

/** Like post, but when the server needs a sudo password it asks for it and then tries again. */
export async function call(path, body) {
  for (;;) {
    try { return await post(path, body) } catch (e) {
      if (!e.needPassword) throw e
      if (!await askPassword(e.needPassword)) throw new Error('Cancelled: no password was typed')
    }
  }
}
// One question at a time, also when several requests need the same password.
let asking = null
async function askPassword(need) {
  while (asking) { const q = asking; const ok = await q.answer; if (q.host === need.host) return ok }
  asking = { host: need.host }
  asking.answer = new Promise(done => { store.ask = { ...need, done } })
  const ok = await asking.answer
  store.ask = null; asking = null
  return ok
}

export async function post(path, body) {
  const r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await r.json()
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { needPassword: data.needPassword })
  return data
}

/** The colors of the desktop theme. They are kept for the next visit, so the page does not flash in other colors first. */
export function paint(colors) {
  const text = JSON.stringify(colors || null)
  if (text === paint.last) return
  paint.last = text; localStorage.setItem('colors', text)
  const { dark, ...rest } = colors || {}, css = document.documentElement.style
  css.cssText = ''
  if (colors) css.colorScheme = dark ? 'dark' : 'light'
  for (const [k, v] of Object.entries(rest)) css.setProperty('--' + k, v)
}

let timer
export async function load() {
  clearTimeout(timer)
  try { store.data = await call('state'); store.offline = false; paint(store.data.colors) } catch (e) { store.offline = e instanceof TypeError ? 'The app is not running. Start it again to continue.' : e.message }
  const busy = store.data?.jobs.some(j => j.status === 'running')
  timer = setTimeout(load, busy ? 1000 : 4000)
}

let hide
export function toast(text, bad = false) {
  store.toast = { text, bad }
  clearTimeout(hide); hide = setTimeout(() => { store.toast = null }, bad ? 9000 : 4000)
}
/** Does something, shows the error if it fails, and refreshes the page. */
export async function act(path, body = {}, done) {
  try { const r = await call(path, body); if (done) toast(done); await load(); return r ?? true } catch (e) { toast(e.message, true); return null }
}

export const size = n => {
  if (!n) return '0 MB'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0
  while (n >= 1000 && i < 4) { n /= 1000; i++ }
  return `${n < 10 && i > 1 ? n.toFixed(1) : Math.round(n)} ${u[i]}`
}
export const place = to => (to === 'local' ? 'this computer' : to)
export const when = t => {
  const d = new Date(t), days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400e3)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return days === 0 ? `today, ${time}` : days === 1 ? `yesterday, ${time}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}, ${time}`
}
export const seconds = ms => (ms < 60e3 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60e3)} min ${Math.round((ms % 60e3) / 1000)} s`)
