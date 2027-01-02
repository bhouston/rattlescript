/** V8 accepts only a whole number of MiB. Bare quantities are bytes. */
export function heapMiB(input: string | number): number {
  const match = typeof input === 'string' ? /^(\d+(?:\.\d*)?|\.\d+)\s*([kmg]b?|b)?$/i.exec(input.trim()) : undefined;
  const amount = typeof input === 'number' ? input : Number(match?.[1]);
  const unit = match?.[2]?.toLowerCase()[0];
  const factor = unit === 'g' ? 2 ** 30 : unit === 'm' ? 2 ** 20 : unit === 'k' ? 1024 : 1;
  const mb = Math.ceil((amount * factor) / 2 ** 20);
  if (!(mb >= 1 && mb <= 2147483647))
    throw new Error('Expected a positive heap-size in bytes or with a b, k, kb, m, mb, g or gb suffix');
  return mb;
}

/** Durations default to seconds. Round positive fractional milliseconds up, never to zero. */
export function milliseconds(input: string | number): number {
  const match = /^(\d+(?:\.\d*)?|\.\d+)\s*(ms|s)?$/i.exec(String(input).trim());
  const value = typeof input === 'number' ? input : Number(match?.[1]);
  const ms = match?.[2]?.toLowerCase() === 'ms' ? value : value * 1000;
  // Multiplication can round e.g. 2.007 seconds just above an integer.
  const nearest = Math.round(ms);
  const result =
    nearest > 0 && nearest / 1000 === value && match?.[2]?.toLowerCase() !== 'ms' ? nearest : Math.ceil(ms);
  if (!(result >= 1 && result <= 2147483647))
    throw new Error('Expected a positive timeout in seconds or milliseconds, e.g. 1.5s or 500ms');
  return result;
}
