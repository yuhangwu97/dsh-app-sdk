// Resolve packages in the consumer project, independent of the DSH working directory.
export const calculator = {
  id: 'calculator',
  entry: import.meta.resolve('dsh-plugin-calculator'),
  tools: ['basic_arithmetic', 'scientific_calculation', 'unit_conversion', 'evaluate_expression'],
}
export const clock = {
  id: 'clock',
  entry: import.meta.resolve('dsh-message-datetime'),
  tools: [],
  contextIncludes: 'Current time:',
  config: { timeZone: 'Asia/Singapore' },
}
