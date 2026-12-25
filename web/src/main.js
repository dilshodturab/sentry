import { createApp } from 'vue'
import App from './App.vue'
import { paint } from './api.js'
import './style.css'
paint(JSON.parse(localStorage.getItem('colors')))
createApp(App).mount('#app')
