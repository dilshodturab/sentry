<script setup>
import { when, place, size, seconds } from './api.js'
defineProps({ list: Array })
const TYPE = { backup: 'Backup', restore: 'Restore', check: 'Check', delete: 'Deleted backups' }
const STATUS = { done: 'Done', failed: 'Failed', cancelled: 'Cancelled' }
const took = h => { const ms = new Date(h.endedAt) - new Date(h.startedAt); return ms > 0 ? seconds(ms) : '' }
</script>

<template>
  <table class="history">
    <thead><tr><th>When</th><th>What</th><th>Result</th><th>New data</th><th>Time</th></tr></thead>
    <tbody>
      <tr v-for="h in list" :key="h.id">
        <td class="num">{{ when(h.startedAt) }}</td>
        <td>{{ TYPE[h.type] }}: {{ h.server }} <span class="soft">{{ h.type === 'restore' ? `to ${h.target}` : `on ${place(h.to)}` }}{{ h.auto ? ', by schedule' : '' }}</span></td>
        <td>
          <span :class="{ good: h.status === 'done', bad: h.status === 'failed' }">{{ h.error === 'Stopped' ? 'Stopped' : STATUS[h.status] || h.status }}</span>
          <span v-if="h.lockMs != null" class="soft">, MongoDB writes waited {{ seconds(h.lockMs) }}</span>
          <div v-if="h.deleted" class="soft">{{ h.deleted.map(when).join('; ') }}</div>
          <div v-if="h.error && h.error !== 'Stopped'" class="bad">{{ h.error }}</div>
          <div v-for="w in h.warnings || []" :key="w" class="warn">{{ w }}</div>
        </td>
        <td class="num">{{ h.added == null ? '' : size(h.added) }}</td><td class="num">{{ took(h) }}</td>
      </tr>
    </tbody>
  </table>
</template>
