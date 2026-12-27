// Centred rays against a perpendicular plate, as in simulation/src/mechanism_tests.rs.
// The engine samples uniformly in solid angle, so projected area alone is insufficient.
function projection(degrees: number, distanceM: number, widthMm: number) {
  const angle = degrees * Math.PI / 180;
  const distance = distanceM * 1000;
  const radiusMm = distance * Math.tan(angle);
  const cap = 2 * Math.sin(angle / 2) ** 2; // 1 - cos(angle), stable near zero
  const w = widthMm / 2, h = 125 / 2;

  // Split a quadrant at the plate corner. From the side normal to the
  // intersection at azimuth b, integrate 1 - cos(atan(side / (d cos φ))).
  // The remaining azimuths in this sector contain the whole cone.
  function sector(side: number, other: number) {
    const end = Math.atan2(other, side);
    const b = Math.min(end, Math.acos(Math.min(1, side / radiusMm)));
    const clipped = b - Math.asin(distance * Math.sin(b) / Math.hypot(distance, side));
    return clipped + (end - b) * cap;
  }
  const coverage = radiusMm <= Math.min(w, h) ? 1
    : Math.min(1, (sector(w, h) + sector(h, w)) / (Math.PI / 2 * cap));
  return {distance, cap, radiusMm, coverage};
}

// Coverage decreases monotonically. Find the widest cone meeting the requested
// fraction, rounding down to a thousandth of a degree so it still meets the goal.
export function spreadForCoverage(fraction: number, distanceM: number, widthMm: number, maxDegrees: number) {
  let low = 0, high = Math.floor(maxDegrees * 1000);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (projection(mid / 1000, distanceM, widthMm).coverage >= fraction) low = mid;
    else high = mid - 1;
  }
  return low / 1000;
}

export function spreadPreview(degrees: number, distanceM: number, widthMm: number) {
  const {distance, cap, radiusMm, coverage} = projection(degrees, distanceM, widthMm);
  // Fixed golden-angle samples illustrate the distribution without jitter while dragging.
  const count = 72;
  const points = Array.from({length: count}, (_, i) => {
    const z = cap * (i + 0.5) / count;
    const r = distance * Math.sqrt(z * (2 - z)) / (1 - z);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    return {x: r * Math.cos(phi), y: r * Math.sin(phi)};
  });
  return {radiusMm, coverage, points};
}
