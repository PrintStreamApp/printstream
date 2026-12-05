/**
 * The `accept` value for a picker of 3D printing files, adjusted for Android's document picker.
 *
 * Android turns each `.ext` in `accept` into a MIME type and filters the picker by it (Chrome and
 * the Capacitor app's WebView alike; Capacitor drops any extension Android cannot map). The stock
 * Files app, however, types most 3D printing files it stores (`.3mf`, `.gcode`, `.bbscfg`, often
 * `.stl`) as plain binary, `application/octet-stream`, so those files show greyed out and cannot be
 * picked, while third-party file managers ignore the filter and work. Adding the binary type on
 * Android makes them selectable there. The trade-off: that picker then also offers other binary
 * files, which each caller already has to handle, as a desktop user can pick one through the
 * dialog's "All files" choice.
 * Desktop pickers keep their exact filter, where the extension list works as written. Pickers for
 * types Android does recognise (images, fonts, zip) keep their exact filter and do not use this.
 */

/** The MIME type Android's stock Files app gives a file whose extension it does not know. */
const ANDROID_GENERIC_BINARY_TYPE = 'application/octet-stream'

/**
 * Build an `accept` attribute from extensions and MIME types.
 *
 * @param types entries such as `.3mf` or `application/json`, in the order they should appear
 * @param userAgent the browser's user agent; injectable for tests
 * @returns the comma-joined list, with the generic binary type appended on Android
 */
export function fileInputAccept(
  types: readonly string[],
  userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent
): string {
  const isAndroid = /android/i.test(userAgent)
  const needsBinaryType = isAndroid && !types.includes(ANDROID_GENERIC_BINARY_TYPE)
  return (needsBinaryType ? [...types, ANDROID_GENERIC_BINARY_TYPE] : types).join(',')
}
