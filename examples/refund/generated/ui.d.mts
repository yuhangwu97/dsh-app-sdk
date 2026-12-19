export declare const fields: {
  readonly "getOrder": readonly ["id","status"]
  readonly "listOrders": readonly ["id","status"]
}
export type OperationId = keyof typeof fields
type Column<K extends OperationId> = (typeof fields)[K][number]
type Scalar = string | number | boolean | null
export type Row<K extends OperationId> = Readonly<Record<Column<K>, Scalar>>
export interface UIOptions<Node> {
  labels?: Partial<Record<Column<OperationId> | 'actions', string>>
  actions?: {
    [K in OperationId]?: ((row: Row<K>) => Node | null) | {
      label: string
      confirm: string
      sent?: string
      unknown?: string
      onConfirm(row: Row<K>): unknown
    }
  }
}
export interface UI<Node> {
  components: Record<OperationId, (card: { tool: string; data: Readonly<Record<string, Scalar>> }) => Node | null>
  tables: { [K in OperationId]: (props: { rows: readonly Row<K>[] }) => Node | null }
  forms: { [K in OperationId]: (props: { data: Row<K> }) => Node | null }
}
type Props = Record<string, unknown>
type Child<Node> = string | NoInfer<Node> | null
export declare function createReactUI<Node>(
  React: { createElement(tag: string, props: Props, ...children: Child<Node>[]): Node },
  options?: UIOptions<Node>,
): UI<Node>
export declare function createVueUI<Node>(
  Vue: { h(tag: string, props: Props, children: Child<Node>[]): Node },
  options?: UIOptions<Node>,
): UI<Node>
