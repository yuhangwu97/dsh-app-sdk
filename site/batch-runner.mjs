import { checkPluginBatch } from '@yuhangwu97/dsh-app-sdk/tooling'
import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const read = async (name) => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))
const flags = process.argv.slice(2)
if (
  flags.some((f) => !['--trust', '--call'].includes(f)) ||
  new Set(flags).size !== flags.length ||
  (flags.includes('--call') && !flags.includes('--trust'))
) {
  throw Error('Use npm start to preview. Review before adding --trust and optionally --call.')
}
const trust = flags.includes('--trust')
try {
  const { concurrency } = await read('./settings.json')
  const result = await checkPluginBatch(await read('./plugin-batch.json'), {
    trust,
    call: flags.includes('--call'),
    concurrency,
  })
  if (trust) {
    const tmp = new URL('./.report-' + randomUUID(), import.meta.url)
    try {
      await writeFile(tmp, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(tmp, new URL('./compatibility.json', import.meta.url))
    } finally {
      await rm(tmp, { force: true })
    }
    console.log('compatibility.json', result.summary)
    if (!result.ok) process.exitCode = 1
  } else console.log(JSON.stringify(result, null, 2))
} catch {
  console.error('No new report. Check the manifest, options, runtime and directory permissions.')
  process.exitCode = 1
}
