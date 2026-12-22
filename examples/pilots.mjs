import { enterprisePilots, verifyPilot } from '@yuhangwu97/dsh-app-sdk/tooling'

const [id, ...rest] = process.argv.slice(2)
const pilots = enterprisePilots.filter((p) => id === undefined || id === p.id)
if (!pilots.length || rest.length) {
  console.error(
    'Usage: node examples/pilots.mjs [' + enterprisePilots.map((p) => p.id).join('|') + ']',
  )
  process.exitCode = 1
} else {
  const results = await Promise.all(pilots.map((p) => verifyPilot(p.id)))
  console.log(JSON.stringify({ synthetic: true, results }, null, 2))
  if (results.some((r) => !r.passed)) process.exitCode = 1
}
