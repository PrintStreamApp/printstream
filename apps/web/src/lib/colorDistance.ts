/**
 * Perceptual color comparison shared by swatch matching and tag color defaults. The maths lives in
 * `@printstream/shared` (`color-distance.ts`), where the model import uses it too.
 */
export { colorDistance, deltaE2000, type Lab } from '@printstream/shared'
