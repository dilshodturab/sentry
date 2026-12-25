<script setup>
const props = defineProps({ items: Array, chosen: Array }), emit = defineEmits(['toggle', 'open'])
const under = p => props.chosen.some(f => p.startsWith(f + '/'))
const inside = p => props.chosen.some(f => f.startsWith(p + '/'))
function expand(i) { i.open = !i.open; if (i.open && !i.items && !i.loading) emit('open', i) }
</script>

<template>
  <ul>
    <li v-for="i in items" :key="i.path">
      <div class="check">
        <input type="checkbox" :aria-label="i.path" :checked="chosen.includes(i.path) || under(i.path)" :disabled="under(i.path)" :indeterminate.prop="!chosen.includes(i.path) && inside(i.path)" @change="emit('toggle', i.path, $event.target.checked)">
        <button v-if="i.type === 'dir'" type="button" :aria-expanded="i.open" @click="expand(i)">{{ i.open ? '▾' : '▸' }} {{ i.name }}</button>
        <span v-else class="mono soft">{{ i.name }}</span>
      </div>
      <template v-if="i.open">
        <p v-if="i.loading" class="inside soft small" role="status"><span class="spinner" /> Loading…</p>
        <p v-else-if="i.error" class="inside bad small">{{ i.error }} <button type="button" class="link small" @click="emit('open', i)">Try again</button></p>
        <p v-else-if="i.items && !i.items.length" class="inside soft small">This folder is empty</p>
        <FolderNode v-else-if="i.items" :items="i.items" :chosen="chosen" @toggle="(p, on) => emit('toggle', p, on)" @open="n => emit('open', n)" />
      </template>
    </li>
  </ul>
</template>
