import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()

// ScrollableDialogBody measures overflow via rAF, which jsdom does not provide.
const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

// Joy's Modal does SSR detection at import time, so load @mui/joy and the component under test
// only after the jsdom globals exist.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react')
const { LibraryDestinationDialog } = await import('./LibraryDestinationDialog')
const { PromptDialogProvider } = await import('./PromptDialogProvider')

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

after(() => {
  dom.window.close()
})

type SubmitInput = { outputFileName?: string; outputFolderId: string | null }

function renderDialog(onSubmit: (input: SubmitInput) => void) {
  // gcTime: Infinity: react-query imported after jsdom detects a browser and would otherwise
  // leave a ref'd 5-minute timer holding the runner open.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  return render(
    <CssVarsProvider>
      <QueryClientProvider client={queryClient}>
        <PromptDialogProvider>
          <LibraryDestinationDialog
            title="Save project"
            description="Choose where to save."
            fileNameField={{ label: 'File name', initialValue: 'benchy', extension: '.3mf' }}
            initialFolderId={null}
            folders={[]}
            bridgeId={null}
            bridgeName="Bridge"
            showRoot
            submitting={false}
            error={null}
            confirmActionLabel={() => 'Save here'}
            onClose={() => {}}
            onSubmit={onSubmit}
          />
        </PromptDialogProvider>
      </QueryClientProvider>
    </CssVarsProvider>
  )
}

/**
 * The save-a-new-file dialog: its name field is the only thing the user types, so it must open
 * ready to overtype and commit on Enter. It is not a <form>, so nothing gives it Enter for free.
 */

test('the suggested name is selected on open', () => {
  renderDialog(() => {})
  const input = screen.getByLabelText('File name') as HTMLInputElement
  assert.equal(input.value, 'benchy')
  assert.equal(input.selectionStart, 0)
  assert.equal(input.selectionEnd, 'benchy'.length)
})

test('Enter in the name field saves, without a trip to the button', () => {
  const submissions: SubmitInput[] = []
  renderDialog((input) => submissions.push(input))
  const input = screen.getByLabelText('File name')
  fireEvent.change(input, { target: { value: 'benchy-v2' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  assert.deepEqual(submissions, [{ outputFileName: 'benchy-v2', outputFolderId: null }])
})

test('Enter does nothing when the name has been cleared', () => {
  const submissions: SubmitInput[] = []
  renderDialog((input) => submissions.push(input))
  const input = screen.getByLabelText('File name')
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  assert.deepEqual(submissions, [])
})

/** A listed library file, with only the fields the destination list reads filled in. */
function listedFile(id: string, name: string) {
  return {
    id, name, kind: '3mf', sizeBytes: 100, uploadedAt: '2026-10-22T12:00:00Z', thumbnailPath: null, folderId: null,
    compatiblePrinterModels: [], plateTypeChips: [], nozzleSizeChips: [], projectFilamentChips: [],
    favorite: false, printCount: 0, lastPrintedAt: null
  }
}

/**
 * The save dialog with its destination files listed: a sliced output (`Benchy.gcode.3mf`, which a
 * `.gcode.3mf` save would replace) beside the project it came from (`Benchy project.3mf`, which it
 * would not). `extension` is the type being saved.
 */
function renderSaveOverDialog(onSubmit: (input: SubmitInput) => void, extension = '.gcode.3mf') {
  globalThis.fetch = async () => new Response(JSON.stringify({
    files: [listedFile('sliced', 'Benchy.gcode.3mf'), listedFile('project', 'Benchy project.3mf')]
  }), { headers: { 'Content-Type': 'application/json' } })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  return render(
    <CssVarsProvider>
      <QueryClientProvider client={queryClient}>
        <PromptDialogProvider>
          <LibraryDestinationDialog
            title="Save sliced file"
            description="Choose where to save."
            showFiles
            fileNameField={{ label: 'File name', initialValue: 'Suggested', extension }}
            initialFolderId={null}
            folders={[]}
            bridgeId="bridge"
            bridgeName="Bridge"
            showRoot={false}
            submitting={false}
            error={null}
            confirmActionLabel={() => 'Save here'}
            onClose={() => {}}
            onSubmit={onSubmit}
          />
        </PromptDialogProvider>
      </QueryClientProvider>
    </CssVarsProvider>
  )
}

/** The clickable row for a listed file, found by its display name. */
async function fileRow(displayName: string): Promise<HTMLElement> {
  const label = await screen.findByText(displayName)
  const row = label.closest('[role="button"]')
  assert.ok(row, `no clickable row for ${displayName}`)
  return row as HTMLElement
}

/**
 * Clicking a file the save would overwrite means "save over this": it must ask to replace at
 * once, not just copy the name and leave the user to find the Save button.
 */

test('clicking a file this save would replace asks to replace it, and saves over it on yes', async () => {
  const submissions: SubmitInput[] = []
  renderSaveOverDialog((input) => submissions.push(input))
  fireEvent.click(await fileRow('Benchy'))
  fireEvent.click(await screen.findByRole('button', { name: 'Replace file' }))
  await waitFor(() => assert.deepEqual(submissions, [{ outputFileName: 'Benchy', outputFolderId: null }]))
})

test('a double click on a file asks once and saves once', async () => {
  const submissions: SubmitInput[] = []
  renderSaveOverDialog((input) => submissions.push(input))
  const row = await fileRow('Benchy')
  fireEvent.click(row)
  fireEvent.click(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Replace file' }))
  await waitFor(() => assert.equal(submissions.length, 1))
  // Give a queued second prompt the chance to appear: it must not.
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(screen.queryByRole('button', { name: 'Replace file' }), null)
  assert.equal(submissions.length, 1)
})

test('declining the replace from a file click saves nothing and keeps the typed name', async () => {
  const submissions: SubmitInput[] = []
  renderSaveOverDialog((input) => submissions.push(input))
  fireEvent.click(await fileRow('Benchy'))
  await screen.findByRole('button', { name: 'Replace file' })
  // Both the save dialog and the prompt have a Cancel; the prompt portals in last.
  const promptCancel = screen.getAllByRole('button', { name: 'Cancel' }).at(-1)
  assert.ok(promptCancel)
  fireEvent.click(promptCancel)
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Replace file' }), null))
  assert.deepEqual(submissions, [])
  assert.equal((screen.getByLabelText('File name') as HTMLInputElement).value, 'Suggested')
})

test('a file of another type cannot be saved over: clicking it does nothing and says why', async () => {
  const submissions: SubmitInput[] = []
  renderSaveOverDialog((input) => submissions.push(input))
  const label = await screen.findByText('Benchy project')
  // Not offered as a pick at all: the row is not a button.
  assert.equal(label.closest('[role="button"]'), null)
  fireEvent.click(label)
  assert.equal(screen.queryByRole('button', { name: 'Replace file' }), null)
  assert.equal((screen.getByLabelText('File name') as HTMLInputElement).value, 'Suggested')
  assert.deepEqual(submissions, [])
  assert.ok(screen.getByLabelText('Only .gcode.3mf files can be replaced here.'))
})

/**
 * Typing a name can reach a file of another type too: the server replaces on an exact final name,
 * so `Benchy.gcode` typed into a `.3mf` save would land on the sliced `Benchy.gcode.3mf`.
 */

test('a typed name that lands on a file of another type blocks the save and says why', async () => {
  const submissions: SubmitInput[] = []
  renderSaveOverDialog((input) => submissions.push(input), '.3mf')
  const save = screen.getByRole('button', { name: 'Save here' })
  await waitFor(() => assert.equal(save.hasAttribute('disabled'), false))

  const input = screen.getByLabelText('File name')
  fireEvent.change(input, { target: { value: 'Benchy.gcode' } })
  assert.ok(screen.getByText('“Benchy.gcode.3mf” is a different file type and can\'t be replaced. Choose another name.'))
  assert.equal(save.hasAttribute('disabled'), true)

  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.click(save)
  assert.equal(screen.queryByRole('button', { name: 'Replace file' }), null)
  assert.deepEqual(submissions, [])
})

test('a typed name that lands on a file of the same type still offers to replace it', async () => {
  renderSaveOverDialog(() => {})
  const save = screen.getByRole('button', { name: 'Save here' })
  await waitFor(() => assert.equal(save.hasAttribute('disabled'), false))
  fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'Benchy' } })
  assert.ok(screen.getByText('Replaces “Benchy” in this folder.'))
  assert.equal(save.hasAttribute('disabled'), false)
  fireEvent.click(save)
  assert.ok(await screen.findByRole('button', { name: 'Replace file' }))
})
