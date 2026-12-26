/** Keep caller-owned data detached while awaiting review and authorization. */
export function snapshot<T>(value: T): T {
  const json = JSON.stringify(value, (_, v) => {
    if (typeof v === 'function' || typeof v === 'symbol' ||
        (typeof v === 'number' && !Number.isFinite(v))) {
      throw new TypeError('Snapshot requires JSON data with finite numbers');
    }
    return v;
  });
  return JSON.parse(json) as T;
}
