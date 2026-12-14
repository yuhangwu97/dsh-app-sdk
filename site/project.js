import { strToU8, zipSync } from 'fflate'
import { starterPackage } from './assets/starter.js'

export function saveProject(name, files) {
  if (!/^[a-z0-9-]+$/.test(name)) throw Error('Invalid archive name')
  const archive = Object.create(null)
  for (const [key, value] of Object.entries(files)) {
    if (!/^[a-z0-9._-]+$/i.test(key) || key === '.' || key === '..' || typeof value !== 'string')
      throw Error('Invalid project file')
    archive[name + '/' + key] = strToU8(value)
  }
  const url = URL.createObjectURL(new Blob([zipSync(archive)], { type: 'application/zip' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name + '.zip'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

const json = (data) => JSON.stringify(data, null, 2) + '\n'

export async function downloadProject(name, files, scripts = { start: 'node app.mjs' }) {
  const version = document.documentElement.dataset.version.slice(1)
  const response = await fetch(new URL('./starter-' + version + '.lock.json', import.meta.url))
  if (!response.ok) throw Error('Cannot load SDK dependency lock')
  const lock = await response.json()
  if (lock.packages['node_modules/@yuhangwu97/dsh-app-sdk'].version !== version)
    throw Error('Wrong SDK version')
  const app = starterPackage(version)
  app.name = lock.name = lock.packages[''].name = name
  app.scripts = scripts
  saveProject(name, { ...files, 'package.json': json(app), 'package-lock.json': json(lock) })
}
