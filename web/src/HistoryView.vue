<script setup>
import { store, when, place, size, seconds } from './api.js'
const TYPE = { backup: 'Backup', restore: 'Restore', check: 'Check', delete: 'Deleted backups' }
const STATUS = { done: 'Done', failed: 'Failed', cancelled: 'Cancelled' }
const took = h => { const ms = new Date(h.endedAt) - new Date(h.startedAt); return ms > 0 ? seconds(ms) : '' }
</script>

<template>
  <h1>History</h1>
  <p v-if="!store.data.history.length" class="soft">Nothing yet. Your backups and restores will be listed here.</p>
  <div v-else class="panel table">
    <table>
      <thead><tr><th>When</th><th>What</th><th>Result</th><th>New data</th><th>Time</th></tr></thead>
      <tbody>
        <tr v-for="h in store.data.history" :key="h.id">
          <td class="num">{{ when(h.startedAt) }}</td>
          <td>{{ TYPE[h.type] }}: {{ h.server }} <span class="soft">{{ h.type === 'restore' ? `→ ${h.target}` : `on ${place(h.to)}` }}{{ h.auto ? ', by schedule' : '' }}</span></td>
          <td>
            <span :class="{ good: h.status === 'done', bad: h.status === 'failed' }">{{ STATUS[h.status] || h.status }}</span>
            <div v-if="h.deleted" class="small soft">{{ h.deleted.map(when).join('; ') }}</div>
            <div v-if="h.error" class="small bad">{{ h.error }}</div>
            <div v-for="w in h.warnings || []" :key="w" class="small warn">{{ w }}</div>
          </td>
          <td class="num">{{ h.added == null ? '' : size(h.added) }}</td><td class="num">{{ took(h) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
