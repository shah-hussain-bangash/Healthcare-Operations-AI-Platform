import { chmodSync, linkSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { transaction } from './database.js'

export async function recoverDatabase(operation, source, destination) {
  if (!['backup', 'restore'].includes(operation) || !source || !destination) {
    throw new Error('Usage: node src/recovery.js backup|restore SOURCE NEW_DESTINATION')
  }
  const target = resolve(destination)
  const directory = mkdtempSync(join(dirname(target), '.careops-recovery-'))
  const stage = join(directory, 'database.sqlite')
  try {
    const input = new DatabaseSync(resolve(source), { readOnly: true })
    try {
      await backup(input, stage)
    } finally {
      input.close()
    }

    const copy = new DatabaseSync(stage)
    try {
      const mode = copy.prepare('SELECT mode FROM instance').get()?.mode
      if (!['demo', 'production'].includes(mode)) throw new Error('Unknown CareOps database mode')
      if (operation === 'restore') {
        transaction(copy, () => copy.exec('DELETE FROM sessions; DELETE FROM oidc_flows;'))
      }
      const journal = copy.prepare('PRAGMA journal_mode=DELETE').get()
      const integrity = copy.prepare('PRAGMA integrity_check').all()
      if (journal.journal_mode !== 'delete' || integrity.length !== 1 || integrity[0].integrity_check !== 'ok' ||
          copy.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('SQLite snapshot verification failed')
      }
    } finally {
      copy.close()
    }
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (lstatSync(target + suffix, { throwIfNoEntry: false })) {
        throw new Error('Destination has SQLite companion files')
      }
    }
    chmodSync(stage, 0o600)
    // A hard link publishes the verified file atomically and refuses to replace an existing target.
    linkSync(stage, target)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await recoverDatabase(...process.argv.slice(2))
    console.log('Verified CareOps database written')
  } catch (error) {
    // SQLite and filesystem errors may contain confidential paths or schema details.
    const reason = error.code === 'EEXIST' ? 'destination already exists' : 'check the operation, SQLite source, and destination directory'
    console.error('Recovery command failed: ' + reason)
    process.exitCode = 1
  }
}
