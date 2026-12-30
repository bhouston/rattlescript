/**
 * Count the arguments of the trigonometric functions modeled by the verifier.
 * @param {string} method
 * @returns {number}
 * @ensures binary: (result === 2) === (method === 'atan2')
 * @ensures unary: (result === 1) === (method === 'sin' || method === 'cos' || method === 'acos' || method === 'tan' || method === 'atan')
 * @ensures arity: result === 0 || result === 1 || result === 2
 */
export function trigArity(method) {
  return method === 'atan2'
    ? 2
    : method === 'sin' || method === 'cos' || method === 'acos' || method === 'tan' || method === 'atan'
      ? 1
      : 0;
}
