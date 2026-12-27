/**
 * Carries painting onto a cut half, a merged part or a simplified mesh off the main thread, through the shared
 * mesh tool worker. On a dense painted model this is seconds of work.
 *
 * A boolean carries its painting inside its own run (`evaluateMeshBooleanJob`), where the result
 * already is.
 */
import { hasPaintToReproject, reprojectPaint, type PaintReprojection, type PaintSource, type RemeshedSurface } from './paintReproject'
import { paintSourcesForWorker, runMeshTool, transferableCopy, type MeshToolRunOptions } from './meshToolWorkerClient'

/**
 * {@link reprojectPaint} in the worker. The arguments are as there, and nothing is changed in place.
 *
 * With nothing painted and one material there is no work, so no worker is started for it.
 */
export async function carryPaint(
  result: Float32Array,
  sources: readonly PaintSource[],
  resultFilamentId: number,
  { onProgress, signal, remeshed }: MeshToolRunOptions & { remeshed?: RemeshedSurface } = {}
): Promise<PaintReprojection> {
  if (!hasPaintToReproject(sources, resultFilamentId)) return { soup: result, paint: {}, coarsened: false }
  return runMeshTool({
    onProgress,
    signal,
    byteLength: sources.reduce((total, source) => total + source.soup.byteLength, result.byteLength),
    onMainThread: () => reprojectPaint(result, sources, resultFilamentId, (fraction) => {
      onProgress?.({ stage: 'painting', fraction })
    }, remeshed),
    message: () => {
      const wire = paintSourcesForWorker(sources)
      const buffer = transferableCopy(result)
      return {
        job: { kind: 'paint', result: buffer, sources: wire, resultFilamentId, remeshed },
        transfer: [buffer, ...wire.map((source) => source.soup)]
      }
    }
  })
}
