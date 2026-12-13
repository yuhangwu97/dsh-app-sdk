import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { templateProgram } from './templates.mjs'

export function checkTemplates(read) {
  const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  for (const prefix of ['', 'en/']) {
    const t = (zh, en) => (prefix ? en : zh)
    const page = read(prefix + 'preview/templates/index.html')
    const panels = [...page.matchAll(/<section data-app="(\w+)"[^>]*>([\s\S]*?)<\/section>/g)]
    assert.deepEqual(panels.map((m) => m[1]), ['knowledge', 'support', 'approval'])
    for (const [, id, panel] of panels) {
      const program = panel.match(/<code data-program>([\s\S]*?)<\/code>/)[1]
        .replaceAll('&quot;', '"')
        .replaceAll('&gt;', '>')
        .replaceAll('&lt;', '<')
        .replaceAll('&amp;', '&')
      assert.equal(program, templateProgram(source, id, t))
      assert.match(program, /new URL\('\.\/input\.json', import\.meta\.url\)/)
      assert.doesNotMatch(program, /process\.env\.(HANDBOOK|USE_DEEPSEEK)/)
      if (id !== 'approval') assert(program.includes("process.argv.includes('--live')"))
      // Check the exact program copied into the ZIP, without installing the SDK in Pages CI.
      execFileSync(process.execPath, ['--input-type=module', '--check'], { input: program })
    }
  }
  console.log('Checked six localized application programs')
}
