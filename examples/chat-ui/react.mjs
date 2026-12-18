import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { createReactChat } from '@yuhangwu97/dsh-app-sdk/client'
import { props } from './props.mjs'

const { DshChat } = createReactChat(React)
createRoot(document.querySelector('#app')).render(React.createElement(DshChat, props))
