export const KITESURF_MIN_SIDE = 16
export const KITESURF_MAX_SIDE = 2560
const KITESURF_MAX_PIXELS = 2560 * 1440

export function fitsKitesurfViewport({ width, height }: { width: number, height: number }): boolean {
  const fits = (side: number) => side >= KITESURF_MIN_SIDE && side <= KITESURF_MAX_SIDE
  return fits(width) && fits(height) && width * height <= KITESURF_MAX_PIXELS
}
