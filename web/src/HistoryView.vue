<script setup>
import { store } from './api.js'
import HistoryTable from './HistoryTable.vue'
</script>

<template>
  <div class="page">
    <section class="box fill">
      <h2>History</h2>
      <div class="body">
        <HistoryTable v-if="store.data.history.length" :list="store.data.history" />
        <p v-else class="soft">Nothing yet. Your backups and restores will be listed here.</p>
      </div>
    </section>
  </div>
</template>
