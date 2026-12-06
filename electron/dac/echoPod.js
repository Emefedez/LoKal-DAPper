'use strict'

const { execFile } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')

const exec = promisify(execFile)
const releaseApi = 'https://api.github.com/repos/BasilSkyWalk/echopod/releases/latest'
const releases = 'https://github.com/BasilSkyWalk/echopod/releases/download/'
const models = { '512mb': 'MINIV898.IMG', '8gb': 'HIFIEC90.IMG' }
const binary = process.platform === 'win32' ? 'echo-sync.exe' : 'echo-sync'

function syncPath() {
  const { app } = require('electron')
  const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build')
  return path.join(root, 'echo-sync', binary)
}

async function download(url, maxBytes) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
  if (!response.ok) throw new Error(`EchoPod download failed (HTTP ${response.status}).`)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw new Error('EchoPod download exceeded the expected size.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function latestRelease() {
  const info = JSON.parse(await download(releaseApi, 1024 * 1024))
  if (!/^v\d+\.\d+\.\d+$/.test(info.tag_name)) throw new Error('EchoPod returned an unexpected release version.')
  const names = new Set(info.assets.map(asset => asset.name))
  if (!names.has('SHA256SUMS.txt')) throw new Error('The latest EchoPod release has no checksum file.')
  return {
    version: info.tag_name,
    models: Object.keys(models).filter(model => names.has(models[model])),
    url: `https://github.com/BasilSkyWalk/echopod/releases/tag/${info.tag_name}`,
  }
}

async function mountedRoot(target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Select a mounted drive.')
  const root = await fs.realpath(target)
  const stat = await fs.stat(root)
  const parent = path.dirname(root)
  const isMount = process.platform === 'win32'
    ? /^[a-z]:\\$/i.test(root)
    : parent !== root && stat.dev !== (await fs.stat(parent)).dev
  if (!stat.isDirectory() || !isMount) throw new Error('Select the root of a mounted drive.')
  return { root, dev: stat.dev }
}

async function linuxDrive(target) {
  const { stdout } = await exec('findmnt', ['--mountpoint', target, '--noheadings', '--output', 'SOURCE'], { timeout: 5000 })
  const partition = stdout.trim()
  if (!/^\/dev\/[a-z\d]+$/i.test(partition)) throw new Error('Select a USB storage volume.')
  const { stdout: rows } = await exec('lsblk', ['--json', '--inverse', '--bytes', '--output', 'PATH,TYPE,TRAN,VENDOR,MODEL,SIZE', partition], { timeout: 5000 })
  const node = JSON.parse(rows).blockdevices[0]
  return { partition, drive: node.type === 'disk' ? node : node.children?.[0] }
}

async function stageFirmware({ target, model, version }, devices) {
  if (!Object.hasOwn(models, model) || !/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('Choose an Echo Mini model and release.')
  const selected = devices.find(device => device.path === target)
  if (!selected) throw new Error('Refresh drives and select the Echo Mini internal storage.')
  const storage = await mountedRoot(target)
  let size = selected.totalBytes
  let internal = /^echo\s*mini$/i.test(selected.name.trim())
  if (process.platform === 'linux') {
    const { drive } = await linuxDrive(storage.root)
    internal ||= drive?.vendor?.trim() === 'ECHOPOD' && /internal/i.test(drive.model || '')
    if (drive?.tran !== 'usb') throw new Error('Connect the Echo Mini over USB in Storage mode.')
    size = Number(drive.size) || size
  }
  if (!internal || size <= 0 || size > 10 * 1024 ** 3) throw new Error('Select the Echo Mini internal storage drive.')
  if ((size < 1024 ** 3) !== (model === '512mb')) throw new Error('The selected model does not match the internal drive size.')

  const file = models[model]
  const conflicts = async () => (await fs.readdir(storage.root)).filter(name =>
    /^(HIFIEC\d+|MINIV\d+|ECHOMINI)\.IMG$/i.test(name) && name !== file)
  const otherImages = await conflicts()
  if (otherImages.length) throw new Error(`Move the existing firmware image off the drive first: ${otherImages.join(', ')}.`)

  const base = `${releases}${version}/`
  const sums = (await download(`${base}SHA256SUMS.txt`, 64 * 1024)).toString('utf8')
  const hash = sums.split(/\r?\n/).map(line => line.match(/^([a-f\d]{64})\s+\*?(\S+)$/i))
    .find(match => match?.[2] === file)?.[1]?.toLowerCase()
  if (!hash) throw new Error(`EchoPod did not publish a checksum for ${file}.`)
  const image = await download(base + file, 64 * 1024 * 1024)
  if (createHash('sha256').update(image).digest('hex') !== hash) throw new Error('The firmware download failed SHA-256 verification.')
  const current = await mountedRoot(target)
  if (current.root !== storage.root || current.dev !== storage.dev || (await conflicts()).length) throw new Error('The firmware destination changed during download. Refresh drives and retry.')
  const temporary = path.join(storage.root, `.echo-update-${randomUUID()}.tmp`)
  try {
    const handle = await fs.open(temporary, 'wx')
    try {
      await handle.writeFile(image)
      await handle.sync()
    } finally { await handle.close() }
    await fs.rename(temporary, path.join(storage.root, file))
  } finally { await fs.unlink(temporary).catch(() => {}) }
  return { file, version }
}

async function buildLibrary(card, internal) {
  const { root } = await mountedRoot(card)
  const args = [root, '--yes']
  if (internal) args.push('--internal', (await mountedRoot(internal)).root)
  const command = syncPath()
  try { await fs.access(command) }
  catch { throw new Error('Bundled echo-sync is missing. Use a LoKal-DAPper build with echo-sync included.') }
  const { stdout, stderr } = await exec(command, args, { windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
  return { output: [stdout, stderr].filter(Boolean).join('\n').trim() }
}

async function ejectStorage(target) {
  const { root } = await mountedRoot(target)
  if (process.platform === 'darwin') {
    await exec('/usr/sbin/diskutil', ['eject', root], { timeout: 30000 })
    return
  }
  if (process.platform !== 'linux') throw new Error('Use Safely Remove Hardware in the Windows taskbar.')
  const { partition, drive } = await linuxDrive(root)
  if (drive?.tran !== 'usb') throw new Error('Select a mounted USB drive.')
  await exec('udisksctl', ['unmount', '--block-device', partition, '--no-user-interaction'], { timeout: 30000 })
}

module.exports = { latestRelease, stageFirmware, buildLibrary, ejectStorage }
