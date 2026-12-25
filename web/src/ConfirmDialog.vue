<script setup>
import { store } from './api.js'
import Popup from './Popup.vue'
const q = store.confirm
</script>

<template>
  <Popup :title="q.title" @close="q.done(false)">
    <ul v-if="q.list" class="changes log"><li v-for="x in q.list" :key="x">{{ x }}</li></ul>
    <p v-if="q.warn" class="note bad">{{ q.warn }}</p>
    <p v-if="q.text" class="soft">{{ q.text }}</p>
    <div class="row"><button class="danger" data-key="y" @click="q.done(true)">{{ q.yes }}</button><button autofocus data-key="Escape" @click="q.done(false)">{{ q.no || 'Cancel' }}</button></div>
  </Popup>
</template>
