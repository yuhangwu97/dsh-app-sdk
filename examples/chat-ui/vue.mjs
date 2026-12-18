import * as Vue from 'vue'
import { createVueChat } from '@yuhangwu97/dsh-app-sdk/client'
import { props } from './props.mjs'
import { orderCard } from './order-card.mjs'

const components = { getOrder: orderCard(Vue.h) }
const { DshChat } = createVueChat(Vue)
Vue.createApp(DshChat, { ...props, components }).mount('#app')
