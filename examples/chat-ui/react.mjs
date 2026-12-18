import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { createReactChat } from '@yuhangwu97/dsh-app-sdk/client'
import { props } from './props.mjs'
import { orderCard } from './order-card.mjs'

const components = { getOrder: orderCard(React.createElement) }
const { DshChat } = createReactChat(React)
createRoot(document.querySelector('#app')).render(React.createElement(DshChat, { ...props, components }))
