import { AppError } from '../contracts/errors.js'
import { businessCatalog } from './business-catalog.js'
import type { BusinessDomain, BusinessOperation, BusinessOperations } from './business.js'

export type BusinessFeature = Readonly<{
  domain: BusinessDomain
  operations: Readonly<BusinessOperations>
}>

type FeatureOptions = {
  connector: BusinessOperations
  /** Restrict the domain further, for example to ['getStock'] in a read-only app. */
  operations?: readonly BusinessOperation[]
}

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'features')
}

function keys(value: object) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(k => typeof k !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, k)))
    invalid()
  return Object.keys(value)
}

function names(value: BusinessOperations) {
  const all = keys(value)
  if (all.some(k => !Object.hasOwn(businessCatalog, k))) invalid()
  return all as BusinessOperation[]
}

/** Allow several domains to use a single connector without enabling unrelated tools. */
function feature(domain: BusinessDomain) {
  return (options: FeatureOptions): BusinessFeature => {
    if (keys(options).some(k => k !== 'connector' && k !== 'operations')) invalid()
    const { connector, operations } = options
    const available = names(connector).filter(k => businessCatalog[k].domain === domain)
    const selected = operations === undefined ? available : operations
    if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
        Array.from(selected).some(k => !available.includes(k))) invalid()
    const bindings = Object.fromEntries(selected.map((k: BusinessOperation) => [k, connector[k]]))
    return Object.freeze({ domain, operations: Object.freeze(bindings) })
  }
}

export const hr = feature('hr')
export const finance = feature('finance')
export const inventory = feature('inventory')
export const sales = feature('sales')
export const service = feature('service')
export const procurement = feature('procurement')

/** Never let a second provider silently replace another operation or its approval policy. */
export function mergeBusinessFeatures(features: readonly BusinessFeature[], business: BusinessOperations = {}): BusinessOperations {
  if (!Array.isArray(features) || !features.length) invalid()
  const seen = new Set(names(business))
  const result = { ...business }
  for (const item of features) {
    if (keys(item).some(k => k !== 'domain' && k !== 'operations')) invalid()
    const selected = names(item.operations)
    if (!selected.length) invalid()
    for (const op of selected) {
      if (seen.has(op) || businessCatalog[op].domain !== item.domain) invalid()
      seen.add(op)
    }
    Object.assign(result, item.operations)
  }
  return result
}
