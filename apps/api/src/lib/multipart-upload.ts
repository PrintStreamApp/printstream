/**
 * The one place a route configures multipart (`multer`) parsing.
 *
 * Every upload route posts one or more files beside a few plain text fields, so they share one set
 * of limits on everything that is not file content. Build an instance here rather than calling
 * `multer()` in a route: some of its limits are unbounded unless they are set.
 */
import multer, { type Multer, type StorageEngine } from 'multer'

/** More than any client sends beside its files (the most today is three). */
const MAX_TEXT_FIELDS = 20
/** Longer than any field name a route reads. */
const MAX_FIELD_NAME_BYTES = 100
/** Room for the longest value a client sends, a signed download URL. */
const MAX_FIELD_VALUE_BYTES = 64 * 1024

export interface MultipartUploadOptions {
  storage: StorageEngine
  /** Largest size of one file, in bytes. */
  maxFileBytes: number
  /** Most files in one request. */
  maxFiles?: number
}

/**
 * Create a multer instance with the shared limits. Text fields are plain names: no route reads a
 * bracketed one (`a[b]`, `a[0]`), so nested and indexed names are refused.
 */
export function createMultipartUpload({ storage, maxFileBytes, maxFiles = 1 }: MultipartUploadOptions): Multer {
  return multer({
    storage,
    limits: {
      fileSize: maxFileBytes,
      files: maxFiles,
      fields: MAX_TEXT_FIELDS,
      parts: MAX_TEXT_FIELDS + maxFiles,
      fieldNameSize: MAX_FIELD_NAME_BYTES,
      fieldSize: MAX_FIELD_VALUE_BYTES,
      fieldNestingDepth: 0,
      fieldArrayIndexLimit: 0
    }
  })
}
