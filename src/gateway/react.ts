import { inboxController, renderInbox, type InboxProps } from './approval-view.js'
import { taskController, type TaskViewOptions } from './task-client.js'
import { chatController, type Chat, type ChatOptions, type ChatProps } from './chat.js'
import { renderChat, type ElementFactory } from './chat-view.js'
import { createReactUi } from './ui-kit.js'
import { createReactStreamingChat } from './ui-stream.js'

// A structural interface keeps the standalone HTTP client free of framework dependencies.
interface ReactRuntime<Node> {
  createElement: ElementFactory<Node>
  useMemo<T>(create: () => T, deps: readonly unknown[]): T
  useSyncExternalStore<T>(subscribe: (notify: () => void) => () => void, read: () => T, server: () => T): T
  useRef<T>(initial: T | null): { readonly current: T | null }
  useEffect(effect: () => void, deps: readonly unknown[]): void
}

/** Call once with React 18+ outside render. Keep client identity stable for one conversation. */
export function createReactChat<Node>(React: ReactRuntime<Node>) {
  function useDshChat({ client, thread, query, persist, intervalMs }: ChatOptions): Chat {
    const store = React.useMemo(() => chatController({ client, thread, query, persist, intervalMs }), [client, thread, query, persist, intervalMs])
    const state = React.useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
    return { ...state, ...store.actions }
  }

  function DshChat(props: ChatProps) {
    const chat = useDshChat(props)
    const log = React.useRef<HTMLElement>(null)
    React.useEffect(() => {
      if (log.current) log.current.scrollTop = log.current.scrollHeight
    }, [chat.messages, chat.turns])
    return renderChat(React.createElement, props, chat, log, 'onChange')
  }
  function useDshTask(options: TaskViewOptions) {
    const { tasks, taskId, intervalMs, readResult, followApproval } = options
    const store = React.useMemo(() => taskController({ tasks, taskId, intervalMs, readResult, followApproval }),
      [tasks, taskId, intervalMs, readResult, followApproval])
    return React.useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  }
  function useInbox(props: InboxProps, view: 'pending' | 'mine') {
    const store = React.useMemo(() => inboxController(props.client.inbox, view), [props.client, props.userKey, view])
    const state = React.useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
    return renderInbox(React.createElement, props, state, store)
  }
  function DshApprovalInbox(props: InboxProps) { return useInbox(props, 'pending') }
  function DshTaskCenter(props: InboxProps) { return useInbox(props, 'mine') }
  return {
    useDshChat, DshChat, useDshTask, DshApprovalInbox, DshTaskCenter,
    ...createReactUi(React),
    useDshStreamingChat: createReactStreamingChat<Node>(React),
  }
}
