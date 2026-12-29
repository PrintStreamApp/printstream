/**
 * Barcode entry for packaged filament and labelled spools. The camera decoder is loaded only
 * while this dialog is open, keeping ZXing out of the ordinary app shell. Hardware barcode
 * readers and browsers without camera access use the same code field and lookup path.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, FormControl, FormLabel, Input, Sheet, Stack, } from '@mui/joy'
import CameraAltRoundedIcon from '@mui/icons-material/CameraAltRounded'
import type { FilamentBarcodeProduct } from '@printstream/shared'
import type { IScannerControls } from '@zxing/browser'
import { extractErrorMessage } from '@printstream/shared'
import { HelperText } from '../../components/HelperText'
import { FormDialog } from '../../components/FormDialog'
import { lookupFilamentBarcode } from './api'
import { useTr } from '../../localization/i18n'

export function SpoolBarcodeDialog({
  open,
  onClose,
  onResolved
}: {
  open: boolean
  onClose: () => void
  onResolved: (product: FilamentBarcodeProduct) => void
}) {
  const { tr } = useTr()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const controlsRef = useRef<IScannerControls | null>(null)
  const lastCameraCodeRef = useRef<string | null>(null)
  const lookingUpRef = useRef(false)
  const [code, setCode] = useState('')
  const [cameraNotice, setCameraNotice] = useState<string | null>(null)
  const [lookupError, setLookupError] = useState<string | null>(null)
  const [lookingUp, setLookingUp] = useState(false)

  const resolveCode = useCallback(async (rawCode: string) => {
    const trimmed = rawCode.trim()
    if (!trimmed || lookingUpRef.current) return
    lookingUpRef.current = true
    setLookingUp(true)
    setLookupError(null)
    try {
      const result = await lookupFilamentBarcode(trimmed)
      if (!result.product) {
        setLookupError(tr('spools.barcode.not-found'))
        return
      }
      controlsRef.current?.stop()
      onResolved(result.product)
      onClose()
    } catch (error) {
      setLookupError(extractErrorMessage(error, tr('spools.barcode.lookup-failed')))
    } finally {
      lookingUpRef.current = false
      setLookingUp(false)
    }
  }, [onClose, onResolved, tr])

  useEffect(() => {
    if (!open) return
    setCode('')
    setLookupError(null)
    setCameraNotice(null)
    lastCameraCodeRef.current = null

    let cancelled = false
    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraNotice(tr('spools.barcode.camera-unsupported'))
        return
      }
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser')
        if (cancelled || !videoRef.current) return
        const reader = new BrowserMultiFormatReader()
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' } }, audio: false },
          videoRef.current,
          (result) => {
            if (!result || lookingUpRef.current) return
            const scanned = result.getText().trim()
            if (!scanned || scanned === lastCameraCodeRef.current) return
            lastCameraCodeRef.current = scanned
            setCode(scanned)
            void resolveCode(scanned)
          }
        )
        // Closing while permission or camera startup is pending runs cleanup before controls exist.
        // Stop the late result here so it cannot leave an orphaned camera stream behind.
        if (cancelled) {
          controls.stop()
          return
        }
        controlsRef.current = controls
      } catch {
        if (!cancelled) {
          setCameraNotice(tr('spools.barcode.camera-unavailable'))
        }
      }
    }
    void startCamera()

    return () => {
      cancelled = true
      controlsRef.current?.stop()
      controlsRef.current = null
    }
  }, [open, resolveCode, tr])

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      busy={lookingUp}
      title={tr('spools.barcode.title')}
      description={tr('spools.barcode.description')}
      error={lookupError}
      submitLabel={tr('spools.barcode.submit')}
      submitDisabled={!code.trim()}
      onSubmit={() => void resolveCode(code)}
      width="min(560px, 100%)"
    >
      <Sheet
        variant="outlined"
        sx={{ overflow: 'hidden', borderRadius: 'md', bgcolor: 'background.level1', aspectRatio: '4 / 3' }}
      >
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label={tr('spools.barcode.camera-preview')}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
        />
      </Sheet>
      {cameraNotice ? <Alert variant="soft">{cameraNotice}</Alert> : null}
      <Stack spacing={0.5}>
        <FormControl>
          <FormLabel>{tr('spools.barcode.code-label')}</FormLabel>
          <Input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void resolveCode(code)
              }
            }}
            startDecorator={<CameraAltRoundedIcon />}
            placeholder={tr('spools.barcode.code-placeholder')}
          />
        </FormControl>
        <HelperText>
          {tr('spools.barcode.reader-hint')}
        </HelperText>
      </Stack>
    </FormDialog>
  )
}
