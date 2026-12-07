import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openDatabase } from '../src/database.js'
import { recoverDatabase } from '../src/recovery.js'

test('recovery CLI publishes a private snapshot and preserves existing files on error', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'careops-recovery-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const original = join(directory, 'original.sqlite')
  openDatabase(original, 'demo').close()
  const originalContents = readFileSync(original)
  const snapshot = join(directory, 'snapshot.sqlite')
  const output = execFileSync(process.execPath, ['src/recovery.js', 'backup', original, snapshot], { encoding: 'utf8' })
  assert.equal(output.trim(), 'Verified CareOps database written')
  if (process.platform !== 'win32') assert.equal(statSync(snapshot).mode & 0o777, 0o600)
  const snapshotContents = readFileSync(snapshot)
  await assert.rejects(recoverDatabase('restore', original, snapshot), { code: 'EEXIST' })
  assert.deepEqual(readFileSync(snapshot), snapshotContents)

  const corrupt = join(directory, 'corrupt.sqlite')
  const recovered = join(directory, 'recovered.sqlite')
  writeFileSync(corrupt, 'synthetic invalid SQLite file')
  await assert.rejects(recoverDatabase('restore', corrupt, recovered))
  writeFileSync(recovered + '-wal', 'synthetic orphaned journal')
  await assert.rejects(recoverDatabase('restore', snapshot, recovered), /companion files/)
  assert.deepEqual(readFileSync(original), originalContents)
  const artifacts = readdirSync(directory).filter(name => !['original.sqlite-wal', 'original.sqlite-shm'].includes(name))
  assert.deepEqual(artifacts.sort(), ['corrupt.sqlite', 'original.sqlite', 'recovered.sqlite-wal', 'snapshot.sqlite'])
})
