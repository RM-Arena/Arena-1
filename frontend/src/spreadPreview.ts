// How much of a spread cone lands on a plate. The engine samples uniformly in solid angle, so
// projected area alone is insufficient.

// The plate as seen from the muzzle: tangents of the angles from the bore line to its edges.
// The vertical pair differs because gravity bends a high shot and a low shot by different amounts.
export type Window = {side:number; above:number; below:number};

export function coneCoverage(degrees: number, {side, above, below}: Window) {
  const angle = degrees * Math.PI / 180;
  const radius = Math.tan(angle);
  if (radius <= Math.min(side, above, below)) return 1;
  const cap = 2 * Math.sin(angle / 2) ** 2; // 1 - cos(angle), stable near zero

  // Split a quadrant at the plate corner. From the side normal to the
  // intersection at azimuth b, integrate 1 - cos(atan(side / cos φ)).
  // The remaining azimuths in this sector contain the whole cone.
  function sector(near: number, other: number) {
    const end = Math.atan2(other, near);
    const b = Math.min(end, Math.acos(Math.min(1, near / radius)));
    const clipped = b - Math.asin(Math.sin(b) / Math.hypot(1, near));
    return clipped + (end - b) * cap;
  }
  const quadrant = (up: number) => (sector(side, up) + sector(up, side)) / (Math.PI / 2 * cap);
  return Math.min(1, (quadrant(above) + quadrant(below)) / 2);
}

// Coverage decreases monotonically. Find the widest cone meeting the requested
// fraction, rounding down to a thousandth of a degree so it still meets the goal.
export function spreadForCoverage(fraction: number, window: Window, maxDegrees: number) {
  let low = 0, high = Math.floor(maxDegrees * 1000);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (coneCoverage(mid / 1000, window) >= fraction) low = mid;
    else high = mid - 1;
  }
  return low / 1000;
}
