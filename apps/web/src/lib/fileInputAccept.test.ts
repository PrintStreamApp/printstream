import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileInputAccept } from './fileInputAccept'

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
const ANDROID_APP_WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; Pixel 5; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36'
const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

// The reported failure: Android's stock Files app types a .3mf as generic binary, so a picker
// filtered to the extension greyed it out while third-party file managers allowed it.
test('Android pickers also accept generic binary files, in Chrome and in the app', () => {
  assert.equal(fileInputAccept(['.3mf', '.stl'], ANDROID_CHROME), '.3mf,.stl,application/octet-stream')
  assert.equal(fileInputAccept(['.3mf', '.stl'], ANDROID_APP_WEBVIEW), '.3mf,.stl,application/octet-stream')
})

test('desktop pickers keep exactly the listed types', () => {
  assert.equal(fileInputAccept(['.3mf', '.stl'], WINDOWS_CHROME), '.3mf,.stl')
})

test('the binary type is not repeated when a caller already lists it', () => {
  assert.equal(fileInputAccept(['.bin', 'application/octet-stream'], ANDROID_CHROME), '.bin,application/octet-stream')
})
