/**
 * How a background mesh run can end other than with a result.
 *
 * On their own so that both the worker and the page can import them: the worker's client builds the
 * worker, so nothing the worker runs may import from it.
 */

/**
 * The GEOMETRY defeated the work, as opposed to the worker failing. Shown to the user and never
 * retried: the worker and the main-thread fallback run the same code, so a retry buys the identical
 * message at the price of a frozen tab.
 */
export class MeshToolDataError extends Error {}

/** The user stopped the run. Never retried and never reported as a failure. */
export class MeshToolCancelledError extends Error {
  constructor() {
    super('The run was cancelled.')
  }
}

/** The project was edited while the run worked on it, so its result describes something else. */
export class MeshToolProjectChangedError extends Error {
  constructor() {
    super('The project changed while this was running.')
  }
}
