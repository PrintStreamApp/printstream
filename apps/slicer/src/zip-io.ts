/**
 * Slicer-local ZIP I/O helpers for reading 3MF (ZIP) archives with yauzl.
 *
 * `openZip` opens an archive in lazy-entry mode; `readZipEntryBuffer` drains a
 * single entry's read stream into a Buffer. Both the main slice pipeline
 * (`index.ts`) and the all-plate merge fallback (`all-plate-fallback.ts`) read
 * 3MF entries, so this is the single shared copy. Kept slicer-local on purpose:
 * the slicer is a separate workspace and must not import from `apps/api`.
 */
import { createWriteStream } from 'node:fs'
import yazl from 'yazl'
import yauzl, { type Entry, type ZipFile } from 'yauzl'
import { text } from '@printstream/shared'
import { SliceFailure } from './slice-failure.js'

export async function openZip(filePath: string): Promise<ZipFile> {
  return await new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true }, (error, zipFile) => {
      if (error || !zipFile) reject(error ?? new SliceFailure(text('slicer.error.three-mf-unreadable')))
      else resolve(zipFile)
    })
  })
}

export async function readZipEntryBuffer(
  zipFile: ZipFile,
  entry: Entry,
  maxBytes = Number.POSITIVE_INFINITY
): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(error ?? new Error(`Failed to read ${entry.fileName}`))
        return
      }
      const chunks: Buffer[] = []
      let received = 0
      stream.on('data', (chunk: Buffer) => {
        received += chunk.byteLength
        if (received > maxBytes) {
          stream.destroy(new Error(`Entry exceeds the maximum decoded size: ${entry.fileName}`))
          return
        }
        chunks.push(chunk)
      })
      stream.on('error', reject)
      stream.on('end', () => resolve(Buffer.concat(chunks)))
    })
  })
}

/** Read a single named entry from a 3MF (ZIP) file on disk as UTF-8 text. Rejects if absent. */
export async function readZipEntryText(filePath: string, entryName: string): Promise<string> {
  const zipFile = await openZip(filePath)
  return await new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, value?: string) => {
      if (settled) return
      settled = true
      zipFile.close()
      if (error) reject(error)
      else resolve(value ?? '')
    }
    zipFile.on('error', finish)
    zipFile.on('end', () => finish(new Error(`Entry not found: ${entryName}`)))
    zipFile.on('entry', (entry: Entry) => {
      if (entry.fileName !== entryName) {
        zipFile.readEntry()
        return
      }
      readZipEntryBuffer(zipFile, entry).then(
        (buffer) => finish(undefined, buffer.toString('utf8')),
        (error) => finish(error instanceof Error ? error : new Error(String(error)))
      )
    })
    zipFile.readEntry()
  })
}

/** Read an engine-produced archive for a bounded whole-package rewrite. */
/** An entry's text, or null when the archive has no such entry. Any other failure is thrown. */
export async function readOptionalZipEntryText(filePath: string, entryName: string): Promise<string | null> {
  try {
    return await readZipEntryText(filePath, entryName)
  } catch (error) {
    if ((error as Error).message === `Entry not found: ${entryName}`) return null
    throw error
  }
}

export async function readAllZipEntries(filePath: string): Promise<Array<{ name: string; buffer: Buffer; mtime: Date }>> {
  const zipFile = await openZip(filePath)
  return await new Promise((resolve, reject) => {
    const entries: Array<{ name: string; buffer: Buffer; mtime: Date }> = []
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      zipFile.close()
      if (error) reject(error)
      else resolve(entries)
    }
    zipFile.on('error', finish)
    zipFile.on('end', () => finish())
    zipFile.on('entry', (entry: Entry) => {
      if (entry.fileName.endsWith('/')) { zipFile.readEntry(); return }
      readZipEntryBuffer(zipFile, entry).then(
        (buffer) => { entries.push({ name: entry.fileName, buffer, mtime: entry.getLastModDate() }); zipFile.readEntry() },
        (error) => finish(error as Error)
      )
    })
    zipFile.readEntry()
  })
}


/** Write replacement entries; callers rename the finished archive atomically. */
export async function writeZip(filePath: string, entries: Array<{ name: string; buffer: Buffer; mtime?: Date }>): Promise<void> {
  const zip = new yazl.ZipFile()
  const stream = createWriteStream(filePath)
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.on('error', reject)
    stream.on('error', reject)
    stream.on('finish', () => resolve())
    zip.outputStream.pipe(stream)
    for (const entry of entries) {
      zip.addBuffer(entry.buffer, entry.name, entry.mtime ? { mtime: entry.mtime } : undefined)
    }
    zip.end()
  })
}
