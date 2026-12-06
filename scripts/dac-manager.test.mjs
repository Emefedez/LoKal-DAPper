import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  sanitizeSegment,
  resolveInsideRoot,
  scanDacRoot,
  renderTemplatePath,
  planReorganize,
  planSmartSort,
  applyReorganize,
  createFolder,
  renameEntry,
  deleteEntries,
  pruneEmptyFolders,
  exportDacPlaylist,
  planLocalSyncToDac,
  applyLocalSyncToDac,
  selectLocalLibraryForDacSync,
  findFuzzyFolderMatches,
  planSmartPlacement,
} = require('../electron/dac/manager.js')

async function withTempDir(prefix, fn) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    return await fn(dir)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

async function writeDummyFile(filePath, content = 'dummy-audio-bytes') {
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  await fsp.writeFile(filePath, content)
}

test('sanitizeSegment strips FAT32/exFAT illegal chars, handles reserved names, dots/spaces, and truncates long names', () => {
  // Illegal characters and control characters
  assert.equal(sanitizeSegment('AC/DC: Back*In?Black <Live> | "1980"\\\x00\x1f'), 'AC_DC_ Back_In_Black _Live_ _ _1980_')

  // Reserved Windows/FAT32/exFAT device names (case-insensitive)
  assert.equal(sanitizeSegment('CON'), 'CON_')
  assert.equal(sanitizeSegment('con'), 'con_')
  assert.equal(sanitizeSegment('NUL'), 'NUL_')
  assert.equal(sanitizeSegment('NuL'), 'NuL_')
  assert.equal(sanitizeSegment('PRN'), 'PRN_')
  assert.equal(sanitizeSegment('AUX'), 'AUX_')
  assert.equal(sanitizeSegment('COM1'), 'COM1_')
  assert.equal(sanitizeSegment('LPT9'), 'LPT9_')

  // Leading/trailing dots and spaces, and empty/fallback handling
  assert.equal(sanitizeSegment('  ...Track Name...  '), 'Track Name')
  assert.equal(sanitizeSegment('...   ...'), 'Unknown')
  assert.equal(sanitizeSegment('', 'Fallback'), 'Fallback')
  assert.equal(sanitizeSegment(null, 'Untitled'), 'Untitled')

  // Length truncation (max 110 chars, no trailing dots/spaces)
  const longName = `${'A'.repeat(108)}..   ${'B'.repeat(40)}`
  const truncated = sanitizeSegment(longName)
  assert.ok(truncated.length <= 110)
  assert.equal(truncated, 'A'.repeat(108))

  const veryLong = 'X'.repeat(160)
  assert.equal(sanitizeSegment(veryLong).length, 110)
})

test('resolveInsideRoot validates relative/absolute paths and rejects escapes or root targeting', () => {
  const root = path.resolve(os.tmpdir(), 'lokal-dac-root-check')

  // Valid relative paths
  const nested = resolveInsideRoot(root, 'Artist/Album/01 - Song.flac')
  assert.equal(nested.root, root)
  assert.equal(nested.relative, 'Artist/Album/01 - Song.flac')
  assert.equal(nested.full, path.join(root, 'Artist', 'Album', '01 - Song.flac'))

  const normalized = resolveInsideRoot(root, './Artist/./Album/../Album/02.mp3')
  assert.equal(normalized.relative, 'Artist/Album/02.mp3')

  // Valid absolute path inside root
  const absInside = path.join(root, 'Playlists', 'Mix.m3u8')
  const resolvedAbs = resolveInsideRoot(root, absInside)
  assert.equal(resolvedAbs.relative, 'Playlists/Mix.m3u8')

  // Reject path traversal
  assert.throws(() => resolveInsideRoot(root, '../escape.flac'), /escapes/i)
  assert.throws(() => resolveInsideRoot(root, 'Artist/../../escape.flac'), /escapes/i)

  // Reject absolute paths outside root
  const outsidePath = path.resolve(os.tmpdir(), 'some-other-folder', 'secret.flac')
  assert.throws(() => resolveInsideRoot(root, outsidePath), /escapes/i)
  assert.throws(() => resolveInsideRoot(root, path.parse(root).root), /escapes/i)

  // Reject root itself unless allowRoot: true
  assert.throws(() => resolveInsideRoot(root, ''), /cannot target the DAC root/i)
  assert.throws(() => resolveInsideRoot(root, '.'), /cannot target the DAC root/i)
  assert.throws(() => resolveInsideRoot(root, root), /cannot target the DAC root/i)

  const allowedRoot = resolveInsideRoot(root, '', { allowRoot: true })
  assert.deepEqual(allowedRoot, { root, full: root, relative: '' })
  const allowedDot = resolveInsideRoot(root, '.', { allowRoot: true })
  assert.deepEqual(allowedDot, { root, full: root, relative: '' })

  // Reject missing root
  assert.throws(() => resolveInsideRoot('', 'file.flac'), /not configured/i)
})

test('scanDacRoot scans nested folders, classifies quality tiers, builds tree/summary, and detects duplicates', async () => {
  await withTempDir('lokal-dac-scan-', async (root) => {
    const hiresFlac = path.join(root, 'Daft Punk', 'RAM', '01 - Give Life Back to Music.flac')
    const losslessWav = path.join(root, 'Daft Punk', 'Discovery', '01 - One More Time.wav')
    const highMp3 = path.join(root, 'Boards of Canada', 'Geogaddi', '02 - Music Is Math.mp3')
    const lowMp3Dup = path.join(root, 'Loose', 'give-life-low.mp3')
    const nonAudio = path.join(root, 'Loose', 'notes.txt')
    const hiddenAudio = path.join(root, '.hidden', 'ignored.flac')
    const emptyFolder = path.join(root, 'EmptyDir')

    await writeDummyFile(hiresFlac, 'A'.repeat(4000))
    await writeDummyFile(losslessWav, 'B'.repeat(3000))
    await writeDummyFile(highMp3, 'C'.repeat(2000))
    await writeDummyFile(lowMp3Dup, 'D'.repeat(1000))
    await writeDummyFile(nonAudio, 'not audio')
    await writeDummyFile(hiddenAudio, 'hidden')
    await fsp.mkdir(emptyFolder, { recursive: true })

    const metadataMap = new Map([
      [hiresFlac, {
        common: {
          title: 'Give Life Back to Music',
          artist: 'Daft Punk',
          album: 'Random Access Memories',
          track: { no: 1 },
          year: 2013,
          genre: ['Electronic'],
        },
        format: {
          codec: 'FLAC',
          lossless: true,
          sampleRate: 96000,
          bitsPerSample: 24,
          bitrate: 2800000,
          numberOfChannels: 2,
          duration: 274,
        },
      }],
      [losslessWav, {
        common: {
          title: 'One More Time',
          artist: 'Daft Punk',
          album: 'Discovery',
          track: { no: 1 },
          year: 2001,
        },
        format: {
          codec: 'PCM',
          lossless: true,
          sampleRate: 44100,
          bitsPerSample: 16,
          bitrate: 1411000,
          numberOfChannels: 2,
          duration: 320,
        },
      }],
      [highMp3, {
        common: {
          title: 'Music Is Math',
          artist: 'Boards of Canada',
          album: 'Geogaddi',
          track: { no: 2 },
          year: 2002,
        },
        format: {
          codec: 'MPEG 1 Layer 3',
          lossless: false,
          sampleRate: 44100,
          bitrate: 320000,
          numberOfChannels: 2,
          duration: 321,
        },
      }],
      [lowMp3Dup, {
        common: {
          title: 'Give Life Back to Music (Radio Edit)',
          artist: 'Daft Punk',
          album: 'Random Access Memories',
          track: { no: 1 },
        },
        format: {
          codec: 'MPEG 1 Layer 3',
          lossless: false,
          sampleRate: 44100,
          bitrate: 128000,
          numberOfChannels: 2,
          duration: 210,
        },
      }],
    ])

    const progressEvents = []
    const result = await scanDacRoot(root, {
      parseFile: async (fp) => metadataMap.get(fp) || {},
      onProgress: (ev) => progressEvents.push(ev),
    })

    assert.equal(result.rootPath, path.resolve(root))
    assert.equal(result.tracks.length, 4)
    assert.ok(progressEvents.length >= 1)
    assert.deepEqual(progressEvents[progressEvents.length - 1], { done: 4, total: 4 })

    const byRel = new Map(result.tracks.map(t => [t.relativePath, t]))

    // Quality tier classifications
    const hires = byRel.get('Daft Punk/RAM/01 - Give Life Back to Music.flac')
    assert.equal(hires.qualityTier, 'hires')
    assert.equal(hires.lossless, true)
    assert.equal(hires.qualityLabel, 'FLAC 24-bit 96kHz')
    assert.equal(hires.bitrate, 2800)

    const lossless = byRel.get('Daft Punk/Discovery/01 - One More Time.wav')
    assert.equal(lossless.qualityTier, 'lossless')
    assert.equal(lossless.lossless, true)
    assert.equal(lossless.qualityLabel, 'WAV 16-bit 44.1kHz')

    const high = byRel.get('Boards of Canada/Geogaddi/02 - Music Is Math.mp3')
    assert.equal(high.qualityTier, 'high')
    assert.equal(high.lossless, false)
    assert.equal(high.bitrate, 320)
    assert.equal(high.qualityLabel, 'MP3 320kbps')

    const low = byRel.get('Loose/give-life-low.mp3')
    assert.equal(low.qualityTier, 'low')
    assert.equal(low.lossless, false)
    assert.equal(low.bitrate, 128)
    assert.equal(low.qualityLabel, 'MP3 128kbps')

    // Summary verification
    assert.equal(result.summary.totalTracks, 4)
    assert.equal(typeof result.summary.totalBytes, 'number')
    assert.ok(result.summary.totalBytes >= 0)
    assert.equal(result.summary.totalDuration, 274 + 320 + 321 + 210)
    assert.deepEqual(result.summary.formatCounts, { FLAC: 1, WAV: 1, MP3: 2 })
    assert.deepEqual(result.summary.qualityCounts, { hires: 1, lossless: 1, high: 1, low: 1 })
    assert.equal(result.summary.duplicateGroups, 1)
    assert.equal(result.summary.totalFolders, 7) // Daft Punk, RAM, Discovery, Boards of Canada, Geogaddi, Loose, EmptyDir

    // Duplicates verification (hi-res FLAC recommended over low MP3)
    assert.equal(result.duplicates.length, 1)
    assert.equal(result.duplicates[0].tracks.length, 2)
    assert.equal(result.duplicates[0].recommendedKeep, 'Daft Punk/RAM/01 - Give Life Back to Music.flac')
    assert.equal(result.duplicates[0].tracks[0].qualityTier, 'hires')
    assert.equal(result.duplicates[0].tracks[1].qualityTier, 'low')

    // Tree structure verification
    assert.equal(result.tree.relativePath, '')
    assert.equal(result.tree.trackCount, 4)
    assert.equal(result.tree.totalBytes, 10000)
    const daftNode = result.tree.children.find(c => c.name === 'Daft Punk')
    assert.ok(daftNode)
    assert.equal(daftNode.trackCount, 2)
    assert.equal(daftNode.totalBytes, 7000)
    assert.deepEqual(daftNode.children.map(c => c.name), ['Discovery', 'RAM'])
    const emptyNode = result.tree.children.find(c => c.name === 'EmptyDir')
    assert.ok(emptyNode)
    assert.equal(emptyNode.trackCount, 0)
  })
})

test('planReorganize and applyReorganize handle dry-run accuracy, collision suffixing, actual moves, and empty folder pruning', async () => {
  await withTempDir('lokal-dac-reorg-', async (root) => {
    const fileA = path.join(root, 'Unsorted', 'Nested', 'a.flac')
    const fileB = path.join(root, 'Unsorted', 'b.flac')
    const fileAlready = path.join(root, 'Radiohead', 'OK Computer', '01 - Airbag.flac')

    await writeDummyFile(fileA, 'track-A-content')
    await writeDummyFile(fileB, 'track-B-content')
    await writeDummyFile(fileAlready, 'airbag-content')

    const tracks = [
      {
        id: 't1',
        relativePath: 'Unsorted/Nested/a.flac',
        filePath: fileA,
        ext: '.flac',
        size: 15,
        artist: 'Radiohead',
        album: 'Kid A',
        trackNo: 1,
        title: 'Everything In Its Right Place',
      },
      {
        // Collides with t1 on the exact same rendered target path!
        id: 't2',
        relativePath: 'Unsorted/b.flac',
        filePath: fileB,
        ext: '.flac',
        size: 15,
        artist: 'Radiohead',
        album: 'Kid A',
        trackNo: 1,
        title: 'Everything In Its Right Place',
      },
      {
        // Already in the exact target location -> unchanged
        id: 't3',
        relativePath: 'Radiohead/OK Computer/01 - Airbag.flac',
        filePath: fileAlready,
        ext: '.flac',
        size: 14,
        artist: 'Radiohead',
        album: 'OK Computer',
        trackNo: 1,
        title: 'Airbag',
      },
    ]

    const template = '{artist}/{album}/{track} - {title}'
    const plan = planReorganize(root, tracks, template)

    // Dry-run accuracy
    assert.equal(plan.totalScanned, 3)
    assert.equal(plan.unchanged, 1)
    assert.equal(plan.operations.length, 2)
    assert.equal(plan.operations[0].relativeFrom, 'Unsorted/Nested/a.flac')
    assert.equal(plan.operations[0].relativeTo, 'Radiohead/Kid A/01 - Everything In Its Right Place.flac')
    assert.equal(plan.operations[1].relativeFrom, 'Unsorted/b.flac')
    assert.equal(plan.operations[1].relativeTo, 'Radiohead/Kid A/01 - Everything In Its Right Place (2).flac')

    // Confirm planReorganize did NOT touch disk
    assert.equal(fs.existsSync(fileA), true)
    assert.equal(fs.existsSync(fileB), true)
    assert.equal(fs.existsSync(plan.operations[0].to), false)

    // Apply moves with empty folder pruning
    const applied = await applyReorganize(root, plan.operations, { pruneEmpty: true })
    assert.equal(applied.failed.length, 0)
    assert.equal(applied.moved.length, 2)
    assert.equal(fs.existsSync(fileA), false)
    assert.equal(fs.existsSync(fileB), false)
    assert.equal(await fsp.readFile(plan.operations[0].to, 'utf8'), 'track-A-content')
    assert.equal(await fsp.readFile(plan.operations[1].to, 'utf8'), 'track-B-content')
    assert.equal(await fsp.readFile(fileAlready, 'utf8'), 'airbag-content')

    // Emptied source folders pruned
    assert.equal(fs.existsSync(path.join(root, 'Unsorted')), false)
    assert.ok(applied.pruned.includes('Unsorted/Nested'))
    assert.ok(applied.pruned.includes('Unsorted'))
  })
})

test('createFolder, renameEntry, deleteEntries (useTrash: false), and pruneEmptyFolders (dryRun true/false)', async () => {
  await withTempDir('lokal-dac-fsops-', async (root) => {
    // createFolder
    const created = await createFolder(root, 'Jazz/Miles Davis')
    assert.equal(created.ok, true)
    assert.equal(created.relativePath, 'Jazz/Miles Davis')
    assert.equal(fs.existsSync(path.join(root, 'Jazz', 'Miles Davis')), true)

    await assert.rejects(() => createFolder(root, '../outside'), /escapes/i)

    // Write files and renameEntry
    const trackPath = path.join(root, 'Jazz', 'Miles Davis', 'so-what.flac')
    await writeDummyFile(trackPath, 'miles-audio')

    const renamed = await renameEntry(root, 'Jazz/Miles Davis/so-what.flac', 'Jazz/Miles Davis/01 - So What.flac')
    assert.equal(renamed.ok, true)
    assert.equal(renamed.from, 'Jazz/Miles Davis/so-what.flac')
    assert.equal(renamed.to, 'Jazz/Miles Davis/01 - So What.flac')
    assert.equal(fs.existsSync(trackPath), false)
    assert.equal(await fsp.readFile(path.join(root, 'Jazz', 'Miles Davis', '01 - So What.flac'), 'utf8'), 'miles-audio')

    // Collision & missing source checks on renameEntry
    const secondTrack = path.join(root, 'Jazz', 'Miles Davis', '02 - Freddie.flac')
    await writeDummyFile(secondTrack, 'freddie-audio')
    await assert.rejects(
      () => renameEntry(root, 'Jazz/Miles Davis/02 - Freddie.flac', 'Jazz/Miles Davis/01 - So What.flac'),
      /already exists/i
    )
    await assert.rejects(
      () => renameEntry(root, 'Jazz/Miles Davis/nonexistent.flac', 'Jazz/Miles Davis/new.flac'),
      /does not exist/i
    )

    // deleteEntries with useTrash: false
    const del = await deleteEntries(root, [
      'Jazz/Miles Davis/02 - Freddie.flac',
      'Jazz/Miles Davis/does-not-exist.flac',
      '../outside-attack.flac',
    ], { useTrash: false })
    assert.deepEqual(del.removed, ['Jazz/Miles Davis/02 - Freddie.flac'])
    assert.equal(del.failed.length, 1)
    assert.match(del.failed[0].error, /escapes/i)
    assert.equal(fs.existsSync(secondTrack), false)
    assert.equal(fs.existsSync(path.join(root, 'Jazz', 'Miles Davis', '01 - So What.flac')), true)

    // pruneEmptyFolders (dryRun: true and dryRun: false)
    await createFolder(root, 'EmptyParent/EmptyChild/DeepEmpty')
    await createFolder(root, 'AnotherEmpty')

    const dryPrune = await pruneEmptyFolders(root, { dryRun: true })
    assert.equal(dryPrune.dryRun, true)
    assert.deepEqual(
      [...dryPrune.removed].sort(),
      ['AnotherEmpty', 'EmptyParent', 'EmptyParent/EmptyChild', 'EmptyParent/EmptyChild/DeepEmpty']
    )
    // Dry run must leave folders intact
    assert.equal(fs.existsSync(path.join(root, 'EmptyParent', 'EmptyChild', 'DeepEmpty')), true)
    assert.equal(fs.existsSync(path.join(root, 'AnotherEmpty')), true)

    const realPrune = await pruneEmptyFolders(root, { dryRun: false })
    assert.equal(realPrune.dryRun, false)
    assert.deepEqual(
      [...realPrune.removed].sort(),
      ['AnotherEmpty', 'EmptyParent', 'EmptyParent/EmptyChild', 'EmptyParent/EmptyChild/DeepEmpty']
    )
    assert.equal(fs.existsSync(path.join(root, 'EmptyParent')), false)
    assert.equal(fs.existsSync(path.join(root, 'AnotherEmpty')), false)
    // Non-empty folder and root must remain
    assert.equal(fs.existsSync(root), true)
    assert.equal(fs.existsSync(path.join(root, 'Jazz', 'Miles Davis', '01 - So What.flac')), true)
  })
})

test('exportDacPlaylist writes #EXTM3U/#EXTINF with relative paths using / and \\ separators', async () => {
  await withTempDir('lokal-dac-playlist-', async (root) => {
    const t1 = 'Daft Punk/Discovery/01 - One More Time.flac'
    const t2 = 'Boards of Canada/Geogaddi/02 - Music Is Math.mp3'
    await writeDummyFile(path.join(root, t1), 'audio1')
    await writeDummyFile(path.join(root, t2), 'audio2')

    // Forward-slash M3U8 inside Playlists/
    const posixRes = await exportDacPlaylist(root, {
      name: 'Road Trip: 2026?',
      format: 'm3u8',
      separator: '/',
      playlistDir: 'Playlists',
      tracks: [
        { relativePath: t1, artist: 'Daft Punk', title: 'One More Time', duration: 320.4 },
        t2,
      ],
    })
    assert.equal(posixRes.ok, true)
    assert.equal(posixRes.count, 2)
    assert.equal(posixRes.relativePath, 'Playlists/Road Trip_ 2026_.m3u8')

    const posixContent = await fsp.readFile(posixRes.fullPath, 'utf8')
    assert.equal(
      posixContent,
      [
        '#EXTM3U',
        '#EXTINF:320,Daft Punk - One More Time',
        '../Daft Punk/Discovery/01 - One More Time.flac',
        '#EXTINF:-1,02 - Music Is Math.mp3',
        '../Boards of Canada/Geogaddi/02 - Music Is Math.mp3',
        '',
      ].join('\r\n')
    )

    // Backslash M3U for Windows/FAT32-style hardware DAPs
    const winRes = await exportDacPlaylist(root, {
      name: 'DAP Mix',
      format: 'm3u',
      separator: '\\',
      playlistDir: 'Playlists',
      tracks: [
        { relativePath: t1, artist: 'Daft Punk', title: 'One More Time', duration: 320 },
      ],
    })
    assert.equal(winRes.ok, true)
    assert.equal(winRes.relativePath, 'Playlists/DAP Mix.m3u')
    const winContent = await fsp.readFile(winRes.fullPath, 'utf8')
    assert.equal(
      winContent,
      [
        '#EXTM3U',
        '#EXTINF:320,Daft Punk - One More Time',
        '..\\Daft Punk\\Discovery\\01 - One More Time.flac',
        '',
      ].join('\r\n')
    )
  })
})

test('planLocalSyncToDac and applyLocalSyncToDac skip virtual/existing tracks and copy new local files to template paths', async () => {
  await withTempDir('lokal-dac-sync-root-', async (dacRoot) => {
    await withTempDir('lokal-local-lib-', async (localLib) => {
      const localNewFlac = path.join(localLib, 'new-track.flac')
      const localExistingFlac = path.join(localLib, 'existing-track.flac')
      const localMissingFlac = path.join(localLib, 'missing-on-disk.flac')

      await writeDummyFile(localNewFlac, 'fresh-lossless-audio-payload')
      await writeDummyFile(localExistingFlac, 'already-present-payload')

      const dacTracks = [
        {
          relativePath: 'Pink Floyd/Dark Side/01 - Time.flac',
          artist: 'Pink Floyd',
          title: 'Time (Remastered 2011)',
        },
      ]

      const localTracks = [
        {
          id: 'ghost-1',
          file_path: 'ghost://tidal/12345',
          title: 'Ghost Song',
          artist: 'Some Artist',
        },
        {
          id: 'stream-1',
          file_path: 'stream://youtube/abcde',
          title: 'Stream Song',
          artist: 'Stream Artist',
        },
        {
          id: 'dup-1',
          file_path: localExistingFlac,
          title: 'Time',
          artist: 'Pink Floyd',
          album: 'The Dark Side of the Moon',
          track_num: 4,
        },
        {
          id: 'missing-1',
          file_path: localMissingFlac,
          title: 'Vanished Track',
          artist: 'No One',
          album: 'Void',
          track_num: 1,
        },
        {
          id: 'new-1',
          file_path: localNewFlac,
          title: 'Money',
          artist: 'Pink Floyd',
          album: 'The Dark Side of the Moon',
          track_num: 6,
          year: 1973,
          genre: 'Progressive Rock',
        },
      ]

      const template = '{artist}/{year} - {album}/{track} - {title}'
      const plan = await planLocalSyncToDac(dacRoot, localTracks, dacTracks, template)

      assert.equal(plan.operations.length, 1)
      assert.equal(plan.skipped.length, 4)

      const skippedByTitle = new Map(plan.skipped.map(s => [s.title, s.reason]))
      assert.equal(skippedByTitle.get('Ghost Song'), 'Not a local audio file')
      assert.equal(skippedByTitle.get('Stream Song'), 'Not a local audio file')
      assert.equal(skippedByTitle.get('Time'), 'Already on DAC')
      assert.equal(skippedByTitle.get('Vanished Track'), 'Local file missing on disk')

      const op = plan.operations[0]
      assert.equal(op.relativeTo, 'Pink Floyd/1973 - The Dark Side of the Moon/06 - Money.flac')
      assert.equal(op.sourcePath, localNewFlac)
      assert.equal(plan.bytesNeeded, Buffer.byteLength('fresh-lossless-audio-payload'))
      assert.equal(plan.fitsOnDevice, true)

      const progress = []
      const applied = await applyLocalSyncToDac(dacRoot, plan.operations, {
        onProgress: (p) => progress.push(p),
      })
      assert.equal(applied.failed.length, 0)
      assert.equal(applied.copied.length, 1)
      assert.equal(applied.copied[0].relativeTo, op.relativeTo)
      assert.deepEqual(progress, [{ done: 1, total: 1 }])

      // File copied to DAC and original local file still intact
      const copiedFullPath = path.join(dacRoot, op.relativeTo)
      assert.equal(await fsp.readFile(copiedFullPath, 'utf8'), 'fresh-lossless-audio-payload')
      assert.equal(await fsp.readFile(localNewFlac, 'utf8'), 'fresh-lossless-audio-payload')

      // Running apply again with same op fails gracefully (errorOnExist: true) rather than overwriting
      const secondApply = await applyLocalSyncToDac(dacRoot, plan.operations)
      assert.equal(secondApply.copied.length, 0)
      assert.equal(secondApply.failed.length, 1)

      // renderTemplatePath sanity check with custom template
      assert.equal(
        renderTemplatePath({ artist: 'A/B', album: 'CON', title: 'Hi?', trackNo: 3, ext: '.flac' }),
        'A_B/CON_/03 - Hi_.flac'
      )
    })
  })
})

test('planSmartPlacement detects fuzzy duplicate author folders (Sweet Pain vs sweet Pain) and multi-author tracks', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dac-smart-'))
  const localSrc = path.join(root, '_src.flac')
  await fsp.writeFile(localSrc, Buffer.alloc(1024))
  try {
    const fakeScan = {
      tree: {
        name: 'DAC',
        relativePath: '',
        children: [
          { name: 'Sweet Pain', relativePath: 'Sweet Pain', children: [] },
          { name: 'sweet Pain', relativePath: 'sweet Pain', children: [] },
          { name: 'Electronic', relativePath: 'Electronic', children: [] },
        ],
      },
      tracks: [{ genre: 'Electronic' }],
    }

    const fuzzy = findFuzzyFolderMatches(['Sweet Pain', 'sweet Pain', 'Electronic'], 'Sweet Pain')
    assert.equal(fuzzy.length, 2)

    const plan = await planSmartPlacement(
      root,
      [
        { id: '1', title: 'Track One', artist: 'Sweet Pain', genre: '', file_path: localSrc },
        { id: '2', title: 'Collab Song', artist: 'Daft Punk, Pharrell Williams', genre: 'Electronic', file_path: localSrc },
      ],
      fakeScan,
      { placementMode: 'author', useGenreFolders: true }
    )

    assert.equal(plan.items.length, 2)
    assert.equal(plan.needsUserChoiceCount, 2)
    assert.equal(plan.items[0].authorCandidates.length, 2)
    assert.ok(plan.items[0].reasons.some(r => r.includes('Multiple matching author folders')))
    assert.ok(plan.items[1].reasons.some(r => r.includes('Multiple authors')))
    assert.deepEqual(plan.items[1].authors, ['Daft Punk', 'Pharrell Williams'])
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('scanDacRoot hides Android, LOST.DIR, .DS_Store, ._* and __MACOSX by default, and deleteEntries removes non-empty folders', async () => {
  await withTempDir('lokal-dac-sys-', async (root) => {
    await writeDummyFile(path.join(root, 'Musica', '01 - Real Track.flac'), 'real-audio')
    await writeDummyFile(path.join(root, 'Android', 'data', 'junk.mp3'), 'android-junk')
    await writeDummyFile(path.join(root, 'LOST.DIR', '12345.mp3'), 'lost-dir-junk')
    await writeDummyFile(path.join(root, '.DS_Store'), 'mac-finder')
    await writeDummyFile(path.join(root, 'Musica', '._01 - Real Track.flac'), 'appledouble')
    await writeDummyFile(path.join(root, '__MACOSX', 'ghost.flac'), 'macosx')
    await writeDummyFile(path.join(root, 'System Volume Information', 'WPSettings.dat'), 'win')
    await fsp.mkdir(path.join(root, 'ToDelete', 'Sub'), { recursive: true })
    await writeDummyFile(path.join(root, 'ToDelete', 'Sub', 'bye.mp3'), 'bye')

    const scan = await scanDacRoot(root, { parseFile: async () => ({}) })
    const topFolders = scan.tree.children.map(c => c.name)
    assert.deepEqual(topFolders, ['Musica', 'ToDelete'])
    assert.equal(scan.tracks.length, 2)

    const del = await deleteEntries(root, ['ToDelete'], { useTrash: false })
    assert.deepEqual(del.removed, ['ToDelete'])
    assert.equal(del.failed.length, 0)
    assert.equal(fs.existsSync(path.join(root, 'ToDelete')), false)
  })
})

test('planSmartPlacement finds nested genre folders (Musica/Rock Español, Musica/Rock Internacional) and respects existing folder override without creating a new folder', async () => {
  await withTempDir('dac-smart-genre-', async (root) => {
    const localSrc = path.join(root, '_avril.flac')
    await fsp.writeFile(localSrc, Buffer.alloc(512))
    const fakeScan = {
      tree: {
        name: 'disk',
        relativePath: '',
        children: [
          {
            name: 'Musica',
            relativePath: 'Musica',
            children: [
              { name: 'Rock Español', relativePath: 'Musica/Rock Español', children: [] },
              { name: 'Rock Internacional', relativePath: 'Musica/Rock Internacional', children: [] },
            ],
          },
        ],
      },
      tracks: [],
    }

    const plan = await planSmartPlacement(
      root,
      [{ id: 'av1', title: 'Complicated', artist: 'Avril Lavigne', genre: 'Rock', file_path: localSrc }],
      fakeScan,
      { placementMode: 'author', useGenreFolders: true }
    )
    assert.deepEqual(plan.existingFolders, ['Musica', 'Musica/Rock Español', 'Musica/Rock Internacional'])
    assert.equal(plan.items[0].genreCandidates.length, 2)
    // English artist must prefer Rock Internacional over Rock Español by default
    assert.equal(plan.items[0].genreCandidates[0].relativePath, 'Musica/Rock Internacional')
    assert.deepEqual(
      plan.items[0].genreCandidates.map(c => c.relativePath).sort(),
      ['Musica/Rock Español', 'Musica/Rock Internacional']
    )

    // Choosing an existing folder directly does not create a new folder
    const picked = await planSmartPlacement(
      root,
      [{ id: 'av1', title: 'Complicated', artist: 'Avril Lavigne', genre: 'Rock', file_path: localSrc }],
      fakeScan,
      {
        placementMode: 'author',
        useGenreFolders: true,
        overrides: { av1: { authorFolder: 'Musica/Rock Internacional' } },
      }
    )
    assert.equal(picked.items[0].willCreateFolder, false)
    assert.equal(picked.items[0].targetRel, 'Musica/Rock Internacional/Complicated.flac')
  })
})

test('planSmartSort gathers loose tracks into existing artist folders (Ibán -> Iban) and groups repeated loose artists (Metrika)', () => {
  const root = path.resolve(os.tmpdir(), 'dac-smart-sort-test')
  const fakeScan = {
    tree: {
      name: 'disk',
      relativePath: '',
      children: [
        {
          name: 'Musica',
          relativePath: 'Musica',
          children: [
            {
              name: 'Rap',
              relativePath: 'Musica/Rap',
              children: [
                { name: 'Iban', relativePath: 'Musica/Rap/Iban', children: [] },
                { name: 'Jaloner', relativePath: 'Musica/Rap/Jaloner', children: [] },
              ],
            },
          ],
        },
      ],
    },
  }
  const tracks = [
    { id: '1', relativePath: 'Musica/Rap/01 - Ibán - loose.flac', folder: 'Musica/Rap', fileName: '01 - Ibán - loose.flac', artist: 'Ibán', title: 'loose' },
    { id: '2', relativePath: 'Musica/Rap/Iban/02 - Ibán - ok.flac', folder: 'Musica/Rap/Iban', fileName: '02 - Ibán - ok.flac', artist: 'Ibán', title: 'ok' },
    { id: '3', relativePath: 'Musica/Rap/01 - Metrika - TOTO DE LOCA.flac', folder: 'Musica/Rap', fileName: '01 - Metrika - TOTO DE LOCA.flac', artist: 'Metrika', title: 'TOTO DE LOCA' },
    { id: '4', relativePath: 'Musica/Rap/01 - Metrika - Ya t Has Corrido_.flac', folder: 'Musica/Rap', fileName: '01 - Metrika - Ya t Has Corrido_.flac', artist: 'Metrika', title: 'Ya t Has Corrido' },
    { id: '5', relativePath: 'Musica/Rap/02 - Roddy Ricch - The Box.flac', folder: 'Musica/Rap', fileName: '02 - Roddy Ricch - The Box.flac', artist: 'Roddy Ricch', title: 'The Box' },
  ]
  const plan = planSmartSort(root, tracks, fakeScan, { groupLooseMin: 2, onlyExisting: false })
  const byFrom = new Map(plan.operations.map(op => [op.relativeFrom, op]))
  assert.equal(plan.operations.length, 3)
  assert.equal(plan.unchanged, 2) // Ibán already in Iban + singleton Roddy Ricch untouched
  assert.equal(byFrom.get('Musica/Rap/01 - Ibán - loose.flac')?.relativeTo, 'Musica/Rap/Iban/01 - Ibán - loose.flac')
  assert.equal(byFrom.get('Musica/Rap/01 - Ibán - loose.flac')?.willCreateFolder, false)
  assert.equal(byFrom.get('Musica/Rap/01 - Metrika - TOTO DE LOCA.flac')?.relativeTo, 'Musica/Rap/Metrika/01 - Metrika - TOTO DE LOCA.flac')
  assert.equal(byFrom.get('Musica/Rap/01 - Metrika - Ya t Has Corrido_.flac')?.relativeTo, 'Musica/Rap/Metrika/01 - Metrika - Ya t Has Corrido_.flac')
})

test('selectLocalLibraryForDacSync skips repeated and worse-quality tracks while allowing upgrades', () => {
  const dacTracks = [
    { relativePath: 'Musica/A.flac', artist: 'Daft Punk', title: 'Around the World', ext: '.flac', lossless: true, qualityTier: 'lossless', bitsPerSample: 16, sampleRate: 44100 },
    { relativePath: 'Musica/B.mp3', artist: 'Linkin Park', title: 'Numb', ext: '.mp3', lossless: false, qualityTier: 'low', bitrate: 128 },
  ]
  const localTracks = [
    { id: 1, file_path: '/lib/around.mp3', artist: 'Daft Punk', title: 'Around the World', bitrate: 128 }, // worse than DAC FLAC -> skip
    { id: 2, file_path: '/lib/numb.flac', artist: 'Linkin Park', title: 'Numb', bit_depth: 24, sample_rate: 96000 }, // better than DAC MP3 -> upgrade
    { id: 3, file_path: '/lib/new-low.mp3', artist: 'Avril Lavigne', title: 'Sk8er Boi', bitrate: 128 }, // local dup (worse)
    { id: 4, file_path: '/lib/new-hi.flac', artist: 'Avril Lavigne', title: 'Sk8er Boi', bit_depth: 16, sample_rate: 44100 }, // local dup (winner)
    { id: 5, file_path: 'ghost://youtube/online/abc', artist: 'Ghost', title: 'Virtual' }, // virtual -> skip
  ]
  const res = selectLocalLibraryForDacSync(localTracks, dacTracks)
  assert.equal(res.stats.skippedWorseQuality, 1)
  assert.equal(res.stats.skippedLocalDup, 1)
  assert.equal(res.stats.skippedVirtual, 1)
  assert.equal(res.stats.upgrades, 1)
  assert.equal(res.tracks.length, 2)
  assert.deepEqual(res.tracks.map(t => t.id).sort(), [2, 4])
  assert.equal(res.tracks.find(t => t.id === 2)?.replacesDacPath, 'Musica/B.mp3')
})

test('planSmartSort leaves semicolon multi-artist and "Album - Artist" folders untouched', () => {
  const root = path.join(os.tmpdir(), 'dac-smart-sort-albums')
  const mk = (folder, file, artist) => ({
    id: `${folder}/${file}`, relativePath: `${folder}/${file}`, folder, fileName: file, artist, title: file,
  })
  const tracks = [
    mk('Rap/Jaloner', '01 - La ley.flac', 'Jaloner; Dabeunotres'),
    mk('Rap/Jaloner', '02 - Otra.flac', 'Jaloner; Dabeunotres'),
    mk('Rap/The Eminem Show - Eminem', '01 - Curtains Up.flac', 'Eminem'),
    mk('Rap/The Eminem Show - Eminem', '02 - White America.flac', 'Eminem'),
    mk('Metal/DOOM (2016)', '01 - Rip.flac', 'Mick Gordon'),
    mk('Metal/DOOM (2016)', '02 - BFG.flac', 'Mick Gordon'),
  ]
  const tree = { name: 'root', relativePath: '', children: [
    { name: 'Rap', relativePath: 'Rap', children: [
      { name: 'Jaloner', relativePath: 'Rap/Jaloner', children: [] },
      { name: 'The Eminem Show - Eminem', relativePath: 'Rap/The Eminem Show - Eminem', children: [] },
    ] },
    { name: 'Metal', relativePath: 'Metal', children: [{ name: 'DOOM (2016)', relativePath: 'Metal/DOOM (2016)', children: [] }] },
  ] }
  const plan = planSmartSort(root, tracks, { tree }, { groupLooseMin: 2 })
  assert.equal(plan.operations.length, 0)
})

test('planSmartPlacement skips songs already on the DAC by default and lets overrides include them', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dac-dup-skip-'))
  const dacScan = {
    tree: { name: 'root', relativePath: '', children: [] },
    tracks: [{ title: 'Sk8er Boi', artist: 'Avril Lavigne', relativePath: 'Rock/Avril Lavigne/03 - Sk8er Boi.flac', qualityTier: 'lossless', ext: '.flac' }],
  }
  const locals = [
    { id: 'a', title: 'Sk8er Boi', artist: 'Avril Lavigne', file_path: '/tmp/a.mp3' },
    { id: 'b', title: 'Complicated', artist: 'Avril Lavigne', file_path: '/tmp/b.mp3' },
  ]
  const plan = await planSmartPlacement(root, locals, dacScan, {})
  assert.equal(plan.items.find(i => i.itemKey === 'a').skip, true)
  assert.equal(plan.items.find(i => i.itemKey === 'b').skip, false)
  const forced = await planSmartPlacement(root, locals, dacScan, { overrides: { a: { skip: false } } })
  assert.equal(forced.items.find(i => i.itemKey === 'a').skip, false)
})

test('planLocalSyncToDac picks the least lossy local variant when duplicates exist', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dac-sync-best-'))
  const srcDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dac-src-best-'))
  const mp3Path = path.join(srcDir, 'song.mp3')
  const flacPath = path.join(srcDir, 'song.flac')
  await fsp.writeFile(mp3Path, 'mp3')
  await fsp.writeFile(flacPath, 'flac')
  const plan = await planLocalSyncToDac(root, [
    { id: 'mp3', title: 'Track One', artist: 'Artist', file_path: mp3Path, bitrate: 320 },
    { id: 'flac', title: 'Track One', artist: 'Artist', file_path: flacPath, lossless: 1, sample_rate: 44100, bit_depth: 16 },
  ], [])
  assert.equal(plan.operations.length, 1)
  assert.equal(plan.operations[0].sourcePath, flacPath)
})

test('Smart Add queues the best source once and keeps low-quality DAP copies unless an upgrade succeeds', async () => {
  const { applySmartPlacement } = require('../electron/dac/manager.js')
  await withTempDir('dac-quality-replacement-', async tmp => {
    const root = path.join(tmp, 'card')
    const old = 'Artist/01 - Song.mp3'
    const live = 'Artist/Song (Live).mp3'
    await writeDummyFile(path.join(root, old), 'old audio')
    await writeDummyFile(path.join(root, live), 'live audio')
    const oldStat = await fsp.stat(path.join(root, old))
    const liveStat = await fsp.stat(path.join(root, live))
    const base = { artist: 'Artist', title: 'Song', album: 'Album', duration: 200 }
    const dacScan = { tracks: [
      { ...base, relativePath: old, bitrate: 128, size: oldStat.size, mtimeMs: oldStat.mtimeMs },
      { ...base, title: 'Song (Live)', relativePath: live, bitrate: 128, size: liveStat.size, mtimeMs: liveStat.mtimeMs },
    ] }
    const bestSource = path.join(tmp, 'best.flac')
    const tracks = [
      { ...base, id: 'low', file_path: path.join(tmp, 'low.mp3'), bitrate: 160 },
      { ...base, id: 'best', file_path: bestSource, track_num: 1 },
    ]

    const defaultPlan = await planSmartPlacement(root, tracks, dacScan)
    assert.equal(defaultPlan.items.length, 1)
    assert.equal(defaultPlan.items[0].trackId, 'best')
    assert.equal(defaultPlan.items[0].skip, true)
    assert.equal(defaultPlan.items[0].betterQualityLocal, true)

    const upgrade = await planSmartPlacement(root, tracks, dacScan, { includeQualityUpgrades: true })
    upgrade.removeReplacedCopies = true
    assert.equal(upgrade.items[0].skip, false)
    const failed = await applySmartPlacement(root, upgrade)
    assert.equal(failed.failed.length, 1)
    assert.equal(await fsp.readFile(path.join(root, old), 'utf8'), 'old audio')

    await writeDummyFile(bestSource, 'better audio')
    const success = await applySmartPlacement(root, upgrade)
    assert.deepEqual(success.removedDuplicates, [old])
    assert.equal(await fsp.readFile(path.join(root, success.copied[0].relativeTo), 'utf8'), 'better audio')
    assert.equal(await fsp.readFile(path.join(root, live), 'utf8'), 'live audio')
  })
})
