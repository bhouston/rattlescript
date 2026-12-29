import { ensures, requires } from '@verifyscript/core';

/** Join two slug words with a hyphen. The result is still a slug. */
export function joinSlug(a: string, b: string): string {
  requires(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b));
  ensures((r: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r) && !/--/.test(r));
  return a + '-' + b;
}
