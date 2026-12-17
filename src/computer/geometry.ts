// Screenshot pixels <-> input points. macOS: screenshots are in device pixels (2x on retina), CGEvent wants points.

/** Pixel coordinate in a screenshot -> point on the display it shows. */
export function pxToPoint(v: number, pixels: number, points: number): number {
  if (!pixels || !points) return v
  return Math.min(points - 1, Math.max(0, (v * points) / pixels))
}
export function pointToPx(v: number, pixels: number, points: number): number {
  if (!pixels || !points) return v
  return Math.min(pixels - 1, Math.max(0, Math.round((v * pixels) / points)))
}
