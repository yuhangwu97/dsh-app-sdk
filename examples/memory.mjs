import { createMemory } from '@yuhangwu97/dsh-app-sdk'
import { memoryPrompt } from '@yuhangwu97/dsh-app-sdk/governance'

const memory = createMemory()
const who = { tenant: 'school', user: 'alice' }
const thread = 'course-help'
let current = await memory.read(who, thread)

// Persist only the text selected by the host after user consent.
current = await memory.setPreference(who, thread, current.version, 'language', '简体中文')
current = await memory.append(who, thread, current.version, { user: '我在学习概率论。' })

// A real application revalidates the session too, before inference and before delivery.
await memory.assertCurrent(who, thread, current.version)
console.log(memoryPrompt(current, '请给我一道入门练习。'))

// A second thread shares preferences but has no prior turns.
const other = await memory.read(who, 'other')
console.log(other.preferences, other.turns)

current = await memory.setPreference(who, thread, current.version, 'language', null)
current = await memory.clear(who, thread, current.version, 'all')
console.log(current.preferences, current.turns)
