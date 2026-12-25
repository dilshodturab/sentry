<script setup>
import { ref, onMounted } from 'vue'
defineProps({ title: String })
const emit = defineEmits(['close']), box = ref(null)
onMounted(() => box.value.showModal())
</script>

<template>
  <dialog ref="box" class="box stack" :aria-label="title" @cancel.prevent="emit('close')" @close="emit('close')"><h2>{{ title }}</h2><slot /></dialog>
</template>
