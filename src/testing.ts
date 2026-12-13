/** Scripted local model for integration tests. Each step is one model request. */
export interface ModelRequest {
  tools?: { name: string; description?: string; input_schema?: Record<string, unknown> }[]
  messages: { role: string; content: unknown }[]
}
export type Step = string | { tool: string; args: Record<string, unknown> }
export type Script = (request: ModelRequest, index: number) => Step
export function scripted(...steps: Step[]): Script {
  return (_, index) => steps[index] ?? 'No more scripted steps'
}

export function frames(step: Step, index: number) {
  const call = typeof step !== 'string'
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_' + index,
        model: 'deepseek-v4-flash',
        role: 'assistant',
        type: 'message',
        content: [],
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: call
        ? { type: 'tool_use', id: 'call_' + index, name: step.tool, input: {} }
        : { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: call
        ? { type: 'input_json_delta', partial_json: JSON.stringify(step.args) }
        : { type: 'text_delta', text: step },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: call ? 'tool_use' : 'end_turn' },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' },
  ]
  return events.map((f) => 'event: ' + f.type + '\ndata: ' + JSON.stringify(f) + '\n\n').join('')
}
