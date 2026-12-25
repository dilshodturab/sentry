import { spawn } from 'node:child_process'
import { getSecrets } from './config.js'

async function telegramApi(token, method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000), body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (r.status === 401 || r.status === 404) throw new Error('Telegram does not accept this bot token')
  if (!data.ok) throw new Error(`Telegram answered ${r.status}: ${data.description || ''}`)
  return data.result
}

/**
 * Telegram bots cannot write to a person by username, only by chat ID. So we look for the
 * ID in the messages that the bot got: the person must press Start in the bot first.
 */
export async function findTelegramChat(token, name) {
  const username = String(name || '').trim().replace(/^(https?:\/\/)?t\.me\//i, '').replace(/^@/, '')
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(username)) throw new Error('Type your Telegram username, for example @myname')
  const bot = await telegramApi(token, 'getMe')
  const updates = await telegramApi(token, 'getUpdates', { limit: 100 })
  const chat = updates.map(u => u.message?.chat).filter(c => c?.type === 'private' && c.username?.toLowerCase() === username.toLowerCase()).at(-1)
  if (!chat) throw new Error(`Open @${bot.username} in Telegram as @${username}, press Start (or send it any message), then save again`)
  return { token, chat: String(chat.id), username: chat.username }
}

export async function sendAlert(title, text) {
  await new Promise(ok => {
    const p = spawn('notify-send', ['-u', 'critical', '-a', 'Server backup', '--', title, text], { stdio: 'ignore' })
    p.on('error', ok); p.on('close', ok)
    setTimeout(() => { p.kill(); ok() }, 5000).unref()
  })
  const { telegram } = getSecrets()
  if (!telegram?.token) return { telegram: false }
  if (!telegram.chat) throw new Error('Telegram is not finished: type your username in App settings and click Save Telegram')
  await telegramApi(telegram.token, 'sendMessage', { chat_id: telegram.chat, text: `❌ ${title}\n${text}` })
  return { telegram: true }
}
export const alertFailure = job => sendAlert(`Backup of ${job.server} failed`, `To: ${job.to === 'local' ? 'this computer' : job.to}\n${job.error}`)
