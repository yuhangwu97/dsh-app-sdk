import type { BusinessTool, OpenApiOptions, Principal } from '@yuhangwu97/dsh-app-sdk/app'

export type OperationId = "getOrder" | "listOrders"
type Authorize = OpenApiOptions['authorize']
export type Host = Pick<OpenApiOptions, 'tenant' | 'baseURL' | 'headers'> & {
  authorize?: (who: Principal, id: OperationId, args: Parameters<Authorize>[2]) => ReturnType<Authorize>
}
export declare function createTools(host: Host): Promise<BusinessTool[]>
