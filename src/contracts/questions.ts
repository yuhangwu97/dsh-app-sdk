/** User input only. An answer cannot grant a tool permission or a review decision. */
export interface AskForm {
  title: string
  fields: readonly {
    name: string
    label: string
    type: 'text' | 'textarea' | 'select' | 'multiselect' | 'date' | 'confirm' | 'file'
    options?: readonly { value: string; label: string }[]
    required?: boolean
  }[]
}

export type AskUser = (form: AskForm, signal?: AbortSignal) => Promise<Record<string, string | string[]>>
