/** JSON.parse keeps only the last value of a repeated field. Reject ambiguous
 * amounts, identifiers and operations, even for escaped or nested keys. */
export function parseModelCostJson(source: string): unknown {
  let fields = 0
  const parsed: unknown = JSON.parse(source, (_, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) fields += Object.keys(value).length
    return value
  })
  // On valid JSON each colon outside a string denotes exactly one member.
  // Counting members before and after parsing avoids reimplementing key decoding.
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    if (quoted && source[i] === '\\') i++
    else if (source[i] === '"') quoted = !quoted
    else if (!quoted && source[i] === ':') fields--
  }
  if (fields !== 0) throw new SyntaxError('Duplicate model cost field')
  return parsed
}
