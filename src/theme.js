import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'

const FILE = join(homedir(), '.local/state/omarchy/current/theme/colors.toml')
const parts = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const mix = (a, b, k) => { const y = parts(b); return '#' + parts(a).map((v, i) => Math.round(v * k + y[i] * (1 - k)).toString(16).padStart(2, '0')).join('') }
const light = h => { const [r, g, b] = parts(h).map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
export const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

/** The page colors from an Omarchy theme file, or null when it has none. */
export function pageColors(text) {
  const c = Object.fromEntries([...text.matchAll(/^(\w+)\s*=\s*["']?(#[0-9a-f]{6})\b/gim)].map(m => [m[1], m[2]]))
  const { background: bg, foreground: ink } = c
  if (!bg || !ink) return null
  // Some themes have a yellow or red that is too weak for text, so it moves towards the text color until it can be read.
  const text4 = (color = ink) => { for (let k = 1; k > 0; k -= 0.1) { const x = mix(color, ink, k); if (contrast(x, bg) >= 4.5) return x } return ink }
  return {
    dark: light(bg) < light(ink), bg, ink, soft: text4(mix(ink, bg, 0.65)), line: mix(ink, bg, 0.3), raise: mix(ink, bg, 0.09),
    go: text4(c.accent), good: text4(c.green), bad: text4(c.red), warn: text4(c.yellow),
  }
}
/** The colors of the current Omarchy theme. Other systems have no such file and get the colors in style.css. */
export const themeColors = () => { try { return pageColors(readFileSync(FILE, 'utf8')) } catch { return null } }
