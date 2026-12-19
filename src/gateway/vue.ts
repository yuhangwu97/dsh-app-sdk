import { taskController, type TaskViewOptions } from './task-client.js'
import { chatController, type Chat, type ChatOptions, type ChatProps } from './chat.js'
import { renderChat } from './chat-view.js'

interface VueRuntime<Node> {
  h(tag: string, props: Record<string, unknown>, children: (string | NoInfer<Node>)[]): Node
  shallowReactive<T extends object>(obj: T): T
  watch(source: () => unknown, callback: () => void, options: { flush: 'sync' | 'post' }): () => void
  onScopeDispose(dispose: () => void): void
}

/** Call once with Vue 3. Use reactive options or getters when changing conversations. */
export function createVueChat<Node>(Vue: VueRuntime<Node>) {
  function useDshChat(options: ChatOptions): Chat {
    let store = chatController(options)
    const chat = Vue.shallowReactive({ ...store.snapshot(), ...store.actions })
    const sync = () => Object.assign(chat, store.snapshot())
    let unsubscribe = store.subscribe(sync)
    Vue.watch(() => [options.client, options.thread, options.query, options.persist, options.intervalMs], () => {
      unsubscribe()
      store = chatController(options)
      unsubscribe = store.subscribe(sync)
      Object.assign(chat, {
        turns: undefined, conversationError: undefined, uploadError: undefined, refresh: undefined, answer: undefined, cancelTurn: undefined,
      }, store.snapshot(), store.actions)
    }, { flush: 'sync' })
    Vue.onScopeDispose(() => unsubscribe())
    return chat
  }

  const DshChat = {
    name: 'DshChat',
    inheritAttrs: false,
    props: {
      client: { type: Object as () => ChatProps['client'], required: true as const },
      thread: String, query: String, persist: Boolean, intervalMs: Number, title: String, welcome: String, placeholder: String,
      suggestions: Array as () => string[], nonce: String,
      uploadFile: Function as unknown as () => NonNullable<ChatProps['uploadFile']>,
      components: Object as () => NonNullable<ChatProps['components']>,
    },
    setup(options: Partial<ChatProps>) {
      if (!options.client) throw new TypeError('DshChat requires a client')
      const props = options as ChatProps
      const chat = useDshChat(props)
      let log: HTMLElement | null = null
      const setLog = (node: HTMLElement | null) => { log = node }
      Vue.watch(() => chat.turns ?? chat.messages, () => {
        if (log) log.scrollTop = log.scrollHeight
      }, { flush: 'post' })
      return () => renderChat<Node>(
        (tag, attrs, ...children) => Vue.h(tag, attrs, children), props, chat, setLog, 'onInput',
      )
    },
  }
  function useDshTask(options: TaskViewOptions) {
    let store = taskController(options)
    const view = Vue.shallowReactive({ ...store.snapshot() })
    const sync = () => Object.assign(view, store.snapshot())
    let unsubscribe = store.subscribe(sync)
    Vue.watch(() => [options.tasks, options.taskId, options.intervalMs, options.readResult, options.followApproval], () => {
      unsubscribe()
      store = taskController(options)
      unsubscribe = store.subscribe(sync)
    }, { flush: 'sync' })
    Vue.onScopeDispose(() => unsubscribe())
    return view
  }
  return { useDshChat, DshChat, useDshTask }
}
