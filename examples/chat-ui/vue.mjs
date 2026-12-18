import * as Vue from 'vue'
import { createVueChat } from '@yuhangwu97/dsh-app-sdk/client'
import { props } from './props.mjs'

const { DshChat } = createVueChat(Vue)
Vue.createApp(DshChat, props).mount('#app')
