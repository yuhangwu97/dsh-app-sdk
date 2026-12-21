import assert from 'node:assert/strict'
import { access, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import {
  createAgent,
  loadSkill,
  tool,
  z,
} from '@yuhangwu97/dsh-app-sdk'
import {
  createTenantGateway,
} from '@yuhangwu97/dsh-app-sdk/gateway'
import {
  isSkill,
  listSkills,
} from '@yuhangwu97/dsh-app-sdk/runtime'

const who = { tenant: 'shop', user: 'kai' }
const invalid = { code: 'INVALID_INPUT' }
const body = (name, extra = '', instructions = 'Verify the return window.') =>
  '---\nname: ' + name + '\ndescription: For order returns\n' + extra + '---\n' + instructions

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'private-skills-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return {
    root,
    async write(name, source = body(name)) {
      const dir = join(root, name)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), source)
      return dir
    },
  }
}

function sanitized(error) {
  assert.equal(error.code, 'INVALID_INPUT')
  assert.doesNotMatch(error.message, /private|forbidden|path-to-key|secret|ENOENT|ELOOP/i)
  assert.equal(error.cause, undefined)
  return true
}

test('discovery returns metadata only in host order and activation re-reads the selected path', async (t) => {
  const { write } = await fixture(t)
  const first = await write('returns')
  const second = await write('业务-2', Buffer.concat([Buffer.from(body('业务-2')), Buffer.of(255)]))
  const file = join(first, 'SKILL.md')
  const catalog = await listSkills([pathToFileURL(second), file])
  assert.deepEqual(catalog, [
    { name: '业务-2', description: 'For order returns', path: await realpath(join(second, 'SKILL.md')) },
    { name: 'returns', description: 'For order returns', path: await realpath(file) },
  ])
  assert.ok(Object.isFrozen(catalog) && Object.isFrozen(catalog[0]))
  assert.equal(isSkill(catalog[0]), false)
  await assert.rejects(loadSkill(catalog[0].path), sanitized)
  await writeFile(file, body('returns', '', 'updated'))
  assert.equal((await loadSkill(catalog[1].path)).instructions, 'updated')
  await writeFile(file, body('changed'))
  await assert.rejects(loadSkill(catalog[1].path), sanitized)
})

test('loads multiline frontmatter, optional fields, CRLF and BOM without exposing paths', async (t) => {
  const { write } = await fixture(t)
  const content = [
    '\uFEFF---', 'name: return-policy', 'description: >-', '  For order', '  returns',
    'license: MIT', 'compatibility: internal application', 'metadata:', '  author: example-org',
    '  version: "1.0"', 'allowed-tools: Read Bash(git:*)', '---', '# Steps', 'Verify order.',
  ].join('\r\n')
  const folder = await write('return-policy', content)
  const url = pathToFileURL(join(folder, 'SKILL.md'))
  const skill = await loadSkill(url)
  assert.deepEqual(skill, {
    name: 'return-policy', description: 'For order returns', license: 'MIT',
    compatibility: 'internal application', metadata: { author: 'example-org', version: '1.0' },
    'allowed-tools': 'Read Bash(git:*)', instructions: '# Steps\r\nVerify order.',
  })
  assert.deepEqual(await loadSkill(url.href), skill)
  assert.ok(Object.isFrozen(skill) && Object.isFrozen(skill.metadata))
  assert.equal(isSkill(skill), true)
  assert.equal(isSkill({ ...skill }), false)
  assert.equal(isSkill(null), false)
})

test('strict YAML and field validation never surfaces source or parser diagnostics', async (t) => {
  const { write } = await fixture(t)
  for (const source of [
    'private', '---\nname: secret\n', body('private', '', '   '), body('private', '', 'a\0b'),
    '---\nname: private\n---\nsecret', '---\ndescription: secret\n---\nbody',
    '---\nname: private\ndescription: " "\n---\nsecret',
    '---\nname: private\ndescription: ' + 'x'.repeat(1025) + '\n---\nsecret',
    '---\nname: private\ndescription: 42\n---\nsecret',
    body('wrong'), body('private', 'description: forbidden\n'),
    body('private', 'secret: unknown\n'), body('private', 'metadata: [secret\n'),
    body('private', 'metadata: &secret { name: x }\n'),
    body('private', 'license: &anchor secret\ncompatibility: *anchor\n'),
    body('private', 'license: !secret forbidden\n'),
    body('private', 'metadata: {version: 1}\n'),
    body('private', 'metadata: {__proto__: secret}\n'),
    body('private', 'metadata: {x: {nested: secret}}\n'),
    body('private', 'allowed-tools: [Read, Bash]\n'),
    body('private', 'compatibility: ' + 'x'.repeat(501) + '\n'),
    body('private', 'license: ' + 'x'.repeat(8192) + '\n'),
    body('private', '', 'x'.repeat(32768)),
  ]) {
    const folder = await write('private', source)
    await assert.rejects(loadSkill(folder), sanitized)
  }
  for (const name of ['Private', '-private', 'private-', 'p--r', 'two_words', 'a'.repeat(65)]) {
    await assert.rejects(loadSkill(await write(name)), sanitized)
  }
  const long = 'a'.repeat(64)
  const source = '---\nname: ' + long + '\ndescription: ' + '好'.repeat(1024) +
    '\ncompatibility: ' + 'x'.repeat(500) + '\n---\nbody'
  assert.equal((await loadSkill(await write(long, source))).description.length, 1024)
})

test('rejects non-local paths, traversal, missing files, directories and hard links', async (t) => {
  const { root, write } = await fixture(t)
  const dir = await write('private')
  const file = join(dir, 'SKILL.md')
  for (const where of [
    '', null, {}, 'https://example.org/secret', new URL('https://example.org/secret'),
    new URL('file://example.org/secret'), pathToFileURL(file).href + '?secret',
    pathToFileURL(file).href + '#secret', join(root, 'path-to-key'), dir + '/../private',
    join(dir, 'other.md'),
  ]) await assert.rejects(loadSkill(where), sanitized)
  await link(file, join(root, 'secret'))
  await assert.rejects(loadSkill(dir), sanitized)
  await mkdir(join(root, 'folder', 'SKILL.md'), { recursive: true })
  await assert.rejects(loadSkill(join(root, 'folder')), sanitized)
})

test('rejects file and directory symlinks, including symlink ancestors', {
  skip: process.platform === 'win32' && 'creating a symlink may require administrator privileges',
}, async (t) => {
  const { root, write } = await fixture(t)
  const dir = await write('private')
  const outside = join(root, 'other')
  await mkdir(join(outside, 'private'), { recursive: true })
  await symlink(join(dir, 'SKILL.md'), join(outside, 'private', 'SKILL.md'))
  await symlink(dir, join(outside, 'linked'), 'dir')
  await symlink(root, join(outside, 'ancestor'), 'dir')
  for (const location of [join(outside, 'private'), join(outside, 'linked'), join(outside, 'ancestor', 'private')]) {
    await assert.rejects(loadSkill(location), sanitized)
    await assert.rejects(listSkills([location]), sanitized)
  }
})

test('rejects duplicates, forged or unselected metadata and unbounded lists at setup', async (t) => {
  const { write } = await fixture(t)
  const dir = await write('returns')
  const [entry] = await listSkills([dir])
  const skill = await loadSkill(dir)
  const second = await loadSkill(dir)
  await assert.rejects(listSkills([dir, dir]), invalid)
  await assert.rejects(listSkills(Array(101).fill(dir)), invalid)
  await assert.rejects(listSkills(dir), invalid)
  for (const skills of [null, dir, [dir], [entry], [{ ...skill }], [skill, second], Array(9).fill(skill)]) {
    assert.throws(() => createAgent({ skills }), invalid)
    assert.throws(() => createTenantGateway({
      authenticate: () => who, tenants: [{ tenant: who.tenant, agent: { skills } }],
    }), invalid)
  }
})

test('real DSH request contains only selected instructions in order and the unmodified task', async (t) => {
  const { root, write } = await fixture(t)
  const first = await write('returns', body('returns',
    'allowed-tools: private_tool\nlicense: private_license\nmetadata: {key: private_metadata}\n',
    'Review return date. See [guide](references/guide.md) or scripts/check.mjs.',
  ))
  const marker = join(root, 'ran')
  await mkdir(join(first, 'references'))
  await writeFile(join(first, 'references', 'guide.md'), 'private_reference')
  await mkdir(join(first, 'scripts'))
  await writeFile(join(first, 'scripts', 'check.mjs'),
    'import { writeFileSync } from "node:fs"; writeFileSync(' + JSON.stringify(marker) + ', "ran")')
  const second = await write('reply', body('reply', '', 'Answer politely.'))
  const inactive = await write('other', body('other', '', 'private_unused'))
  const catalog = await listSkills([first, inactive, second])
  const active = [await loadSkill(catalog[0].path), await loadSkill(catalog[2].path)]
  let observed
  const agent = createAgent({
    skills: active,
    model: { script(request) { observed = request; return 'done' } },
  })
  active.reverse()
  await write('returns', body('returns', '', 'private_changed'))
  const report = await agent.ready()
  assert.deepEqual(report, { profile: 'sdk-minimal', tools: [], plugins: [] })
  for (const input of [' ', '  /run private']) await assert.rejects(agent.run(input, who), invalid)
  const result = await agent.run('Check A41', who)
  assert.equal(result.text, 'done')
  assert.equal(result.modelCalls, 1)
  assert.deepEqual(result.executedTools, [])
  const message = observed.messages.find((message) => message.role === 'user').content[0].text
  assert.match(message, /returns.*For order returns.*Review return date.*reply.*Answer politely.*Check A41$/s)
  assert.doesNotMatch(JSON.stringify(observed), /private_|private-skills-/)
  assert.doesNotMatch(JSON.stringify(result), /Review return date|Answer politely/)
  await assert.rejects(access(marker), { code: 'ENOENT' })
})

test('gateway snapshots selected skills per tenant and preserves ordinary input elsewhere', async (t) => {
  const { write } = await fixture(t)
  const active = [await loadSkill(await write('returns'))]
  const seen = []
  const model = { script(request) { seen.push(request.messages[0].content[0].text); return 'ok' } }
  const gateway = createTenantGateway({
    authenticate: (tenant) => ({ ...who, tenant }),
    tenants: [
      { tenant: 'shop', agent: { model, skills: active } },
      { tenant: 'other', agent: { model } },
    ],
  })
  active.length = 0
  await gateway.run('shop', 'Question')
  await gateway.run('other', 'Question')
  assert.match(seen[0], /Verify the return window\..*Question$/s)
  assert.equal(seen[1], 'Question')
})

test('allowed-tools cannot bypass a host authorization check', async (t) => {
  const { write } = await fixture(t)
  const skill = await loadSkill(await write('returns', body('returns', 'allowed-tools: read_order\n')))
  let executed = false
  const lookup = tool({
    name: 'read_order', description: 'Check order', input: z.object({ id: z.string() }),
    output: z.object({ ok: z.boolean() }), authorize: () => false,
    execute: () => { executed = true; return { ok: true } },
  })
  const agent = createAgent({
    skills: [skill], tools: [lookup],
    model: { script: () => ({ tool: lookup.name, args: { id: 'A41' } }) },
  })
  await assert.rejects(agent.run('Check return window', who), { code: 'DENIED' })
  assert.equal(executed, false)
})
