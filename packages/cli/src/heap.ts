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
