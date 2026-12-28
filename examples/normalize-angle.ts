/**
 * @requires Number.isSafeInteger(angle) && angle >= -360 && angle <= 360
 * @ensures range: 0 <= result && result < 180
 * @ensures congruent: (angle - result) % 180 === 0
 */
export function normalizeAngle(angle: number): number {
  return ((angle % 180) + 180) % 180;
}
