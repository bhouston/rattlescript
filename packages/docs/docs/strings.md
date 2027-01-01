# Strings

## Check a truncation

Save this as `truncate.js`. It cuts a long label and marks it with an ellipsis.

```js
/**
 * @param {string} label
 * @param {int} width
 * @returns {string}
 * @requires width >= 1
 * @ensures result.length <= width
 * @ensures label.length > width || result === label
 * @ensures label.length <= width || (result.endsWith("…") && result.slice(0, -1) === label.slice(0, width - 1))
 */
export function truncate(label, width) {
  if (label.length <= width) return label;
  return label.slice(0, width - 1) + '…';
}
```

```sh
vsc check truncate.js
```

Replace `width - 1` with `width` and the checker reports a label such as `"\uffff\ufffe"` whose result is one code unit too long.

The `length` of a string counts UTF-16 code units, as in JavaScript, so a limit on `length` is not a limit on the characters that a reader sees. An emoji such as `"😀"` has length 2, and each half of it, a lone surrogate, is an ordinary value.

String parameters, locals, results and literals work in TypeScript, JSDoc and `.vts` files, including contracts and bounded quantifiers over indices. Counterexamples print strings as JavaScript literals, with `\uXXXX` escapes for non-printable code units and surrogates. A `.vts` refinement can constrain a string, for example `type Name = string where nonEmpty;`. [Common functions](common-functions.md) has more string examples, such as masking a card number.

## Supported operations

| Operation                                                | What VerifyScript checks                                                                                                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `===`, `!==`, `<`, `<=`, `>`, `>=`                       | Equality and code-unit order, so `"a" < "B"` is false. `==` and `!=` between two strings mean `===` and `!==`.                                                                        |
| `a + b`, `s += t`, `` `x${s}` ``                         | Concatenation. A number, bigint or boolean operand or template part is converted with `String(x)`.                                                                                    |
| `String.fromCharCode(m, n)`                              | One UTF-16 code unit for each argument, with its integer part modulo 65536.                                                                                                           |
| `String.fromCharCode(...codes)`                          | One code unit for each number of the array, in executable code.                                                                                                                       |
| `String.fromCodePoint(m, n)`                             | One or two code units for each argument. You must prove that each one is a whole number in `0..0x10ffff`.                                                                             |
| `String(x)`, `x.toString()`                              | Exact decimal for a safe integer or bigint, or `true`/`false`. See [conversion](#convert-numbers-to-strings).                                                                         |
| `x.constructor.name`                                     | `'String'`, `'Number'`, `'BigInt'` or `'Boolean'` if `x` names a value of that one type. Any other value is an error.                                                                 |
| `s.length`                                               | The number of UTF-16 code units. `"😀".length` is 2.                                                                                                                                  |
| `s[i]`                                                   | The code unit at `i`. You must prove `0 <= i && i < s.length`, since JavaScript returns `undefined` otherwise.                                                                        |
| `s.charAt(i)`                                            | The code unit at `i`, or `""` out of range.                                                                                                                                           |
| `s.codePointAt(i)`                                       | A code point in `0..0x10ffff`, or `undefined` out of range.                                                                                                                           |
| `s.charCodeAt(i)`                                        | A code unit in `0..65535`, or `NaN` out of range. Where the result has to be an `int`, you must prove `i` in range.                                                                   |
| `s.indexOf(t)`, `s.indexOf(t, from)`                     | The first match at or after `from`, clamped to `0..s.length`. `"abc".indexOf("", 10)` is `3`.                                                                                         |
| `s.lastIndexOf(t)`, `s.lastIndexOf(t, from)`             | The last match at or before `from`, clamped to `0..s.length`. An empty `t` gives `from`, or `s.length`.                                                                               |
| `s.at(i)`                                                | The code unit at `i`, counted from the end if `i` is negative. `undefined` outside the string.                                                                                        |
| `s.repeat(n)`, `"text".repeat(n)`                        | A literal count from 0 to 100, or any count for a string literal. You must prove `n >= 0`.                                                                                            |
| `s.includes(t, from?)`, `s.startsWith(t, from?)`         | Matches at the clamped position.                                                                                                                                                      |
| `s.endsWith(t, end?)`                                    | A match ending at the clamped position.                                                                                                                                               |
| `s.slice(start, end?)`                                   | Negative positions count from the end. Positions clamp, and `start >= end` gives `""`.                                                                                                |
| `s.substr(start, length?)`                               | A negative start counts from the end. A nonpositive length gives the empty string.                                                                                                    |
| `s.substring(start, end?)`                               | Positions clamp to `0..s.length` and swap when reversed.                                                                                                                              |
| `s.replace(pattern, "literal")`                          | Replaces the first occurrence of a string pattern. An empty pattern prepends the replacement.                                                                                         |
| `s.replaceAll("text", "literal")`                        | Replaces every occurrence, from left to right.                                                                                                                                        |
| `s.replace(t, v)`, `s.replaceAll(t, v)`                  | Less is known of a [computed replacement](#computed-replacements).                                                                                                                    |
| `s.split("text")[k]`                                     | The part at a literal index `k` from 0 to 8. See [reads of a split](#parts-of-a-split).                                                                                               |
| `s.trim()`, `s.trimStart()`, `s.trimEnd()`               | Removes all JavaScript white space and line terminators, including non-ASCII ones such as U+00A0 and U+FEFF.                                                                          |
| `s.toLowerCase()`, `s.toUpperCase()`                     | Known facts for all strings, and more for ASCII. See [upper and lower case](#upper-and-lower-case).                                                                                   |
| `s.toLocaleLowerCase("de")`, `s.toLocaleUpperCase("de")` | The same as without a language, except for a few languages. See [languages](#languages).                                                                                              |
| `a.localeCompare(b, "en", { numeric: true })`            | A whole number that is 0 for equal strings. See [languages](#languages).                                                                                                              |
| `s.concat(a, b)`                                         | The same as `s + a + b`, where each argument is a string.                                                                                                                             |
| `s.normalize("NFC")`                                     | Known facts for all strings, exact for ASCII. See [normal forms](#normal-forms).                                                                                                      |
| `s.padStart(n, t)`, `s.padEnd(n, t)`                     | Pads to `n` code units with copies of `t`, a space by default. A longer string is unchanged. The result is exact if `t` is constant.                                                  |
| `/pattern/.test(s)`                                      | Membership in a regular language. No `g` or `y` flag. See [regular expressions](#regular-expressions).                                                                                |
| `s.replace(/pattern/, "literal")`                        | The first match changes. Single-unit alternatives such as `(y\|e)` work with literal replacements without `$`. See [replace and split](#replace-and-split-with-a-regular-expression). |
| `s.split(/pattern/)[k]`                                  | Read like a split with a string. See [the patterns](#split-with-a-regular-expression).                                                                                                |
| `s.search(/pattern/)`                                    | The index of the first match, or `-1`. See [search and match](#search-and-match).                                                                                                     |
| `s.match(/pattern/) !== null`                            | The same as `/pattern/.test(s)`. See [search and match](#search-and-match).                                                                                                           |
| `s.match(/pattern/g)`                                    | The texts of all matches, or `null` without one. See [read all matches](#read-all-matches).                                                                                           |
| `for (const m of s.matchAll(/pattern/g))`                | Visits each match with its groups. See [read all matches](#read-all-matches).                                                                                                         |
| `const it = s.matchAll(/pattern/g)`                      | `it.next()` gives the matches in order. See [read each match](#read-each-match).                                                                                                      |

**Details**

- The index of `charAt`, `charCodeAt` and `codePointAt` can be any number. JavaScript drops its fraction and takes `NaN` as 0. Other numeric arguments must be safe integers. A helper can calculate one in a `number` parameter or result, such as a position limited to `0..s.length`. Its contract must say when it returns its argument, for example `implies(low <= x && x <= high, result === x)`, and the caller must require `Number.isSafeInteger(x)`.
- The separator of `split` is any string or a [regular expression](#split-with-a-regular-expression). A top-level `const` whose text VerifyScript can calculate, such as `'-' + '-'`, counts as a literal.
- Iterate with an index `while` loop or a [counted `for` loop](vts/loops.md#loop-with-for-and-forof). Scans bounded by `s.length` get the same [inferred bounds](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan) as arrays. `for...of` [visits code points](#visit-each-character) instead of code units.
- Other string methods report `String method X is unsupported`. One of these is `isWellFormed`. `x?.toString()` is rejected too.
- Inside a quantifier or an array callback, these report `String method X is unsupported in a quantifier or an array callback`: `trim`, `trimStart`, `trimEnd`, `toLowerCase`, `toUpperCase`, `toLocaleLowerCase`, `toLocaleUpperCase`, `localeCompare`, `normalize`, `padStart`, `padEnd`, `repeat` with a count that is not a literal, and `replace`, `split` and `search` with a character class or quantifier in a regular expression.
- A quantifier or an array callback can read only `s.split("text")[k]` from a split, with a string literal as the separator, a literal index and no limit.
- Checked exports guard string parameters with `typeof x === "string"` and evaluate string preconditions at runtime.

## Visit each character

`for...of` over a string visits its code points. Save this as `indent.ts` and run `vsc check indent.ts`:

```ts
/** @ensures result >= 0 && result <= text.length */
export function indent(text: string): number {
  let count = 0;
  for (const char of text) {
    if (char !== ' ') break;
    count++;
  }
  return count;
}
```

- An element has one code unit, or two for a pair of surrogates such as `'😀'`. A surrogate without its other half is an element of its own. So the number of elements can be less than `text.length`.
- `[...text]` and `Array.from(text)` give the same elements as an array of strings.
- The verifier knows that each element is a part of the text, that the text starts with the first and ends with the last, and that a text without surrogates has `text.length` elements. It does not know which element is at a later index. For that, read `text[i]` in a counted loop.
- An array pattern as in `for (const [c] of text)`, a mapper in `Array.from(text, f)` and more than one element in the literal, as in `[...text, 'x']`, are unsupported.

## Guard a part that can be missing

`url.split('?')[1]` has the type `string` in TypeScript, but it is `undefined` for a URL without a `?`. Save this as `params.ts` and run `vsc check params.ts`. The `if` is the guard: the code adds the part only where there is one.

```ts
/** @ensures sourceUrl.includes('?') || result === targetUrl */
export function copySearchParams(targetUrl: string, sourceUrl: string): string {
  const searchParams = sourceUrl.split('?')[1];
  if (searchParams) targetUrl += `?${searchParams}`;
  return targetUrl;
}
```

Test for the missing part with a condition, `!`, `===` or `??`, or prove that it exists with `s.includes('?')`. Where code uses an unguarded part as a string, the checker reports `s.split('?')[1] can be undefined`.

- A local without a type annotation can hold the missing part if later code tests the local.
- A class method has no `undefined` values, so there the part must always exist.

## Split a constant into a lookup table

A module can split a string literal once and read the resulting table by index. Here the precondition rules out a missing entry. The checker also knows which string occupies the first position.

```js
const months = 'Jan_Feb_Mar'.split('_');

/**
 * @param {int} index
 * @returns {string}
 * @requires 0 <= index && index < 3
 * @ensures implies(index === 0, result === 'Jan')
 */
export function monthName(index) {
  return months[index];
}
```

## Parts of a split

A split has an exact result for these reads, directly or through a `const`:

```ts
/** @ensures result === '' || line.includes('=') */
export function value(line: string): string {
  const parts = line.split('=');
  return parts.length === 2 ? parts[1] : '';
}

/** @ensures !result.includes('/') && path.endsWith(result) */
export function fileName(path: string): string {
  return path.split('/').pop()!;
}
```

| Read                                 | Value                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `parts[k]`, `parts.at(k)`            | The part at a literal index from 0 to 8, or `undefined`.                                         |
| `parts.length`                       | The number of parts, which is at least 1 unless the separator is `''`.                           |
| `parts.at(-1)`, `s.split('/').pop()` | The last part. If matches of the separator can overlap, see [what is known](#limits-of-a-split). |
| `s.split('/').shift()`               | The first part.                                                                                  |

- After `const p = s.split(',')`, a guard such as `p.length > 3` proves that `p[3]` exists.
- `const [name, value = ''] = line.split('=')` reads the parts one by one. A name without a default can be `undefined`, except the first one. The pattern takes no `...rest`. Use `slice` for that.
- An empty separator gives the code units, so `''.split('')` has no parts. A separator that is a parameter can be empty, so `s.split(separator)[0]` can be `undefined` unless the contract says `separator !== ''`.
- `s.split(',', n)` keeps the first `n` parts. The limit is any number. JavaScript drops its fraction and takes it modulo 2<sup>32</sup>, so 0, 0.5, `NaN` and `Infinity` give no parts and -1 gives all of them. For a limit that is not a safe integer, VerifyScript knows only that there are at most `n` parts if `n` is not negative.

### Use the whole array

The whole array works like any other [array of strings](vts/collections.md#check-array-callbacks): in `for...of`, with an index that is a variable, in `every`, `some`, `find`, `filter`, `map`, `slice`, `includes` and `indexOf`, as an argument and as a result.

```ts
/** @ensures result.every((part) => !part.includes(',')) && result.length >= 1 */
export function cells(line: string): readonly string[] {
  return line.split(',');
}

/** @ensures !result.includes('/') && path.includes(result) */
export function firstName(path: string): string {
  const parts = path.split('/');
  for (const part of parts) if (part !== '') return part;
  return '';
}
```

An index, `length`, `join` and the searches of an array need no name for it, also in a contract:

```ts
/** @ensures result === path.split('.').includes('constructor') */
export function isUnsafe(path: string): boolean {
  const parts = path.split('.');
  return parts.includes('constructor');
}
```

For another use, give the array a name first, except in a checked call such as `count(text.split(' '))`, `for (const word of line.split(' '))`, a `return`, a spread and a chain that is returned or stored in a `const`, such as `return line.split(',').filter((part) => part !== '')`.

Of a part at a variable index, VerifyScript knows that:

- it occurs in the string, and has no match of the separator.
- it is the same as the read with a literal index for the first three parts, and as the last part unless matches of the separator can overlap.

### Take parts off with shift

`parts.shift()` removes the first part of a split that a `const` holds, and moves the others down by one:

```ts
/**
 * @ensures implies(path === '', result.length === 0)
 * @ensures implies(!path.includes('/') && path !== '', result.length === 1 && result[0] === path)
 */
export function splitPath(path: string): string[] {
  const paths = path.split('/');
  if (paths[0] === '') paths.shift();
  return paths;
}
```

- The value of `parts.shift()` is `undefined` if no part is left, and the array then stays empty. Handle that case, as in `parts.shift() ?? ''`.
- To use the value, call `shift` where the statement always evaluates it first, as in `const first = parts.shift()` or `if (parts.shift() === '')`. In a class method, `shift` on a named split works only as a statement.
- The array cannot get a second name, be stored in an object or be changed in a closure. Copy it with `[...parts]` or `parts.slice()`. No other method can change it.
- A loop that calls `shift` needs an invariant and `@decreases parts.length`.

### Join the parts of a split

`join` with the separator of the split gives a part of the string back, and the result is exact:

```ts
/** @ensures path.includes('/') ? result === path.slice(0, path.lastIndexOf('/')) : result === '' */
export function dirname(path: string): string {
  return path.split('/').slice(0, -1).join('/');
}
```

Leave out the test for `'/'`, as in `result === path.slice(0, path.lastIndexOf('/'))`, and the checker reports a path without one.

This works without a `slice`, and for `slice(from, to)` with literal positions: `from` is 0 to 8, and `to` is 0 to 8 or -1. With -1, matches of the separator must not be able to overlap.
`join` with another separator replaces each match, so `s.split('/').join('-')` is the same as `s.replaceAll('/', '-')`. The separator of the split must be a string literal that is not empty, and the array must be the whole split. The other separator can be any string, and a `$` in it has no special meaning. After `slice`, `map` or `filter`, or for a split with a limit or a regular expression, only the facts about [`join` of any array](vts/collections.md#search-copy-and-join-arrays) are known. After `slice` and `filter`, the text is also known to be no longer than the string if the other separator is not longer than each match of the first one.

### Limits of a split

- The count of parts is exact for a string separator, and for a regular expression such as `/\r?\n/` whose matches consume exactly one occurrence of a single delimiter. Other regular expressions generally connect the length to only the first three matches.
- For a literal string and one character set repeated one or more times, a direct expression such as `'a,b,c,d'.split(/[,]+/).length` computes the full count.
- VerifyScript does not know how the parts add up to the string. A failed contract about parts beyond those above can show an impossible model.
- If two matches of the separator can overlap, as those of `'aa'` in `'aaa'` can, VerifyScript knows of the last part only that it ends the string and has no match. The same holds for a separator that is a variable, and for a regular expression whose matches do not all end with a character that is a match by itself, such as `/,\s*/`.
- The precondition of a function cannot search in a split, as in `s.split(',').includes('a')`, because VerifyScript finds no string that satisfies it.

## Regular expressions

`/pattern/flags.test(s)` is checked exactly when the receiver is a regular-expression literal, or a [constant](#name-a-regular-expression) that holds one, and the pattern is regular.

```ts
export function joinSlug(a: string, b: string): string {
  requires(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b));
  ensures((r: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r) && !/--/.test(r));
  return a + '-' + b;
}
```

Import `requires` and `ensures` from `@verifyscript/core` to check this function. Join with `'--'` instead and the checker reports `a = "0", b = "0"`.

As in JavaScript, the pattern matches UTF-16 code units, or code points with the `u` flag, and without anchors it succeeds if any substring matches, so `/[0-9]+/.test(s)` does not imply `/^[0-9]+$/.test(s)`.

`test`, `match`, `search` and `replace` take every pattern listed below. `split` takes fewer, and the result of `replace` is [exact](#replace-and-split-with-a-regular-expression) for the same ones.

**Supported patterns**

- Literal characters, also `]`, `{` and `}` without a backslash, the escapes `\t \n \v \f \r \0 \xHH \uHHHH`, escaped syntax characters, `\d \D \w \W \s \S` and `.`, which excludes `\n`, `\r`, U+2028 and U+2029.
- Character classes with ranges and negation. A negated class such as `[^a]` matches any other code unit, including a lone surrogate.
- Groups `(...)`, `(?<name>...)` and `(?:...)`, and alternation.
- The greedy or lazy quantifiers `*`, `+`, `?`, `{m}`, `{m,}` and `{m,n}` with counts up to 1000.
- `^` and `$`, also inside groups, as in `/(^|,)a(,|$)/`.
- Word boundaries `\b` and `\B`, as in `/\bimport\b/`.
- Lookahead `(?=...)` and `(?!...)`. For example, `/^(?!00)[0-9]{2}$/` accepts two digits other than `00`.
- Lookbehind `(?<=...)` and `(?<!...)`. At the start of the pattern it can hold any part without an assertion, and `^`, as in `/(?<=^|: )[a-z]+/`. After another part each alternative is a single character, a class or `^`.
- A backreference such as `\1` to a group that can match at most 64 texts, as in `/^\d+([-:])\d+\1\d+$/`. The group must always be matched before the backreference, so `/(a)?\1/` is refused.

**Supported flags**

- `s`, so that `.` matches every code unit.
- `m`, so that `^` and `$` also match next to a line terminator.
- `i` uses UTF-16 case pairs, including `é` and `É`. Without `u`, `/k/i` does not match the Kelvin sign.
- `u`, so that `.` and `[^a]` match a whole surrogate pair, and with the escapes `\u{...}` and `\p{...}`. Without the flag, `/^.$/` matches no emoji. A property has the characters that it has in the Node.js version that runs `vsc`. See [Unicode properties](#unicode-properties) for what is known of one such as `\p{L}`.

**Rejected**

Everything else reports `Unsupported regular expression`:

- The `g` and `y` flags on `test` of a literal or in a contract, because the answer depends on `lastIndex`. A constant with such a flag has [rules of its own](#patterns-with-a-lastindex). Also the `v` and `d` flags.
- Modifiers such as `(?i:...)`, `\p{...}` without the `u` flag, `\cX`, octal escapes, an escape of a character that needs none, as in `\q`, and a range with a class at its end, as in `[\d-z]`.
- An anchor, a word boundary, a lookahead or a lookbehind in a group that can repeat, as in `/(?:(?!--).)*/`.
- With the `u` flag, a class with surrogates, such as `.` or `[^a]`, in a group that can repeat or in a lookbehind of several characters. Also a pattern that can match an empty string at a word boundary, a lookahead or a lookbehind, as in `/\B/u`, because Node.js can find such a match inside a surrogate pair.
- A regular expression in a local variable, unless the code [only tests it](#choose-between-regular-expressions) or [runs `exec` with it in a loop](#read-all-matches), and the properties of a regular expression other than [`source`](#name-a-regular-expression).

### Unicode properties

A property of few ranges of characters, such as `\p{ASCII}` or `\p{White_Space}`, is exact. For one with more than 16 ranges, such as `\p{L}`, a class that contains it is exact up to U+00FF. From there on, only its longest ranges surely match, such as the Chinese characters for `\p{L}`, and characters below its first or above its last one surely do not:

```ts
/** @ensures implies(result, name !== '' && !name.includes(' ')) && implies(name === 'été', result) */
export function isWord(name: string): boolean {
  return /^[\p{L}\p{N}]+$/u.test(name);
}
```

For any other character both answers are possible, so a claim about it fails with a counterexample that can be impossible. The same test of the same text always has the same answer. Such a property is unsupported in a negative lookahead or lookbehind.

### Name a regular expression

A top-level function can use a constant of its file:

```ts
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** @ensures !result || !s.includes(' ') */
export function isSlug(s: string): boolean {
  return slug.test(s);
}
```

The constant stands for its literal in `slug.source`, `typeof slug`, `slug.test(s)`, `const m = slug.exec(s)`, `s.replace(slug, t)`, `s.replaceAll(slug, t)`, `s.split(slug)`, `s.search(slug)` and `s.match(slug)`.

- Parentheses and type assertions around the literal or the name change nothing, as in `const slug = /^[a-z]+$/ as RegExp`.
- A regular expression is an object that other code can change, so the file cannot export it or use it in any other way, and needs an `import` or `export` of its own.
- The type of `s` in `s.search(slug)` can hide another object, as in `const s: string = liar` with `liar` of type `any`, whose method `search` changes the pattern. So if a file that the check reads has the name `compile`, `setPrototypeOf`, `__proto__`, `defineProperties` or a symbol such as `Symbol.replace`, or the text `'flags'`, the code has to show that `s` is a string. It does for a string literal, a template, a sum with `+`, a parameter with the type `string` of a function with a contract, a local variable that only gets such values, and the result of a method such as `trim` or `slice` on one of these.
- To export it with arbitrary consumers, write `export const slug = Object.freeze(/^[a-z]+$/)`, without the `g` or `y` flag. Functions in other files can then use it, also under another name, through a re-export or as `m.slug`. `Object.freeze` does not stop the old method [`compile`](verification.md#changes-to-built-ins-prototypes-and-methods), so no file that the check reads can use `slug` in another way, such as `const other = slug` or `find(slug)`, pass on the module as a whole, load it with `import('./slug.js')` or use `eval`.
- In an application where you control all consumers, `vsc check -p tsconfig.json --closed-regex-imports` lets you use `export const slug = /^[a-z]+$/` with a static named import such as `import { slug as segment } from './constants.js'`. The API option is `closedRegexImports: true`. This assumes every consumer is in the supplied program. A tsconfig alone makes no such promise. Do not use it when a plugin or external package can reach the pattern. Use only `segment.test(s)`, `segment.source` and `typeof segment`. Passing the mutable pattern to a string method could expose it to a custom receiver. The checker refuses re-exports, namespace imports of the exporting module, dynamic loading, escaping aliases, writes and stateful patterns. The assumption appears in `--assumptions` and `--evidence`.
- The constant can hold `new RegExp(text, flags)`, if VerifyScript can calculate both texts. They can use string literals, templates, `+`, whole numbers in a text, `join` on a constant list, the `source` of another constant pattern, and earlier constants of the file with such a value, as in ``new RegExp(`^(?:${words.join('|')})$`)``.
- An `--isolated` function can use a constant with a literal that the file does not export. The check trusts that `t.split(slug)` in other code of the file calls the method of a string, unless the file has one of the names above.
- The `source` property keeps the pattern text and escapes without the delimiters or flags. The value of `typeof slug` is `"object"`.
- A fresh `new RegExp(pattern, flags).test(s)` can use the same texts. The flags are optional. A fresh global expression starts at zero. A sticky expression must match at zero, and cannot also use multiline mode.

### Patterns with a lastIndex

`test` and `exec` of a constant with the `g` or `y` flag start at its `lastIndex`, which each call changes. The usual way is to set it first:

```ts
const word = /[a-z]+/y;

/** @ensures implies(text === '', !result) */
export function wordAt(text: string, at: number): boolean {
  word.lastIndex = at;
  return word.test(text);
}
```

- A match is only known to need one somewhere in the text. So the result is `false` if `/[a-z]+/` does not match `text`, and otherwise unknown. The parts of the result of `exec` are parts of the text.
- After `word.lastIndex = 0`, the result is exact if the call is the first work of the next statement and its argument is a name or a string literal, as in `word.lastIndex = 0; return word.test(text)`. With the `y` flag the match starts at the start of the text.
- Code can only assign a number to `lastIndex`, in a statement of its own. A checked function cannot read it.
- These calls are unsupported in contracts, callbacks and loop conditions.

### Choose between regular expressions

A function can test one of several constant patterns, from a condition or from an object of regular expressions:

```ts
const patterns = { DE: /^[0-9]{5}$/, US: /^[0-9]{5}(-[0-9]{4})?$/ };

/** @ensures !(country === 'DE' && result) || code.length === 5 */
export function isPostalCode(code: string, country: 'DE' | 'US'): boolean {
  return patterns[country].test(code);
}
```

- The forms are `(strict ? re : other).test(s)`, `patterns[key].test(s)`, and a `const` in the function with one of these values, as in `const pattern = strict ? re : other`.
- The key must be the name of a field. For a key of the type `string`, test `Object.hasOwn(patterns, key)` first.
- Other code could change a pattern that it gets, also in a frozen object. So the file cannot export the object, and every use of it and of the `const` in the file must be a `test`, `key in patterns`, `Object.hasOwn(patterns, key)` or `Object.keys(patterns)`.
- An `--isolated` function can use such constants too.

### Search and match

Store the result of `s.match(/pattern/)` or `/pattern/.exec(s)` in a `const` to read its groups:

```ts
/** @ensures implies(date === '2020-01', result === '2020') */
export function year(date: string): string {
  const match = date.match(/^([0-9]{4})-[0-9]{2}$/);
  return match ? match[1]! : '';
}
```

- Use the result as a condition, compare it with `null`, or read `match[0]`, `match[1]` or `match?.[1]`. A pattern such as `const [, year] = match` reads groups, too. The verifier proves that there is a match for each of them except `match?.[1]`.
- Read a named group as `match.groups.year` or `match?.groups?.year`, or with `const { year } = match.groups`. In TypeScript, write `match.groups!`.
- A group that takes part in each match is a string. A group that an alternative, a quantifier such as `?` or `*`, or a negative lookahead can leave out is a string or `undefined`, as in `/^(a)?b$/`. Write `match[1] ?? ''` for such a group.
- The text of a group is exact if everything between it and `^`, and between it and `$`, has a fixed width. If only one side does, the group needs a fixed width too. So all groups of `/^(\d{4})-(\d{2})$/` are exact, and none of `/^(a+)(b+)$/`.
- Every other group is only known to be a part of the text, if it takes part. That includes a group inside another one. A match without a fixed place is a part of the text.
- `Number(match[1])` and `+match[1]` are `NaN` for a group that is `undefined`.
- `index` and `length` are unsupported. With the `g` flag, `match` gives [the texts of all matches](#read-all-matches) without their groups.
- A decimal digit after an optional sign suffices to rule out `NaN` for `parseInt(match[1], 10)`, as with `/^UTC([+-]\d{1,2})$/`.

`s.search(/pattern/)` is the index of the first match in UTF-16 code units, or `-1`:

```ts
/** @ensures !/[?#]/.test(result) && url.startsWith(result) */
export function path(url: string): string {
  const end = url.search(/[?#]/);
  return end < 0 ? url : url.slice(0, end);
}
```

- The index is exact for the patterns whose match [`replace`](#replace-and-split-with-a-regular-expression) knows exactly. For other patterns that `test` takes, such as `/a|b/`, it is exactly `-1` if there is no match, and otherwise only known to be from `0` to `s.length`.
- Without a name for the result and without the `g` flag, `s.match(/pattern/)` is supported only where code asks whether there is a match: compared with `null`, or as a condition, as in `if (s.match(/a/))` and `!s.match(/a/)`.
- A function can return the call, as in `return /[.!?]/.exec(s)` with the result type `RegExpExecArray | null`. The contract and a caller only know whether the result is `null`.
- `search`, such a condition and a returned `exec` ignore the `g` flag. They need a regular expression as the argument, not a string.

### Match a pattern from a caller

A parameter, result or local of a top-level function can have the type `RegExp`, also beside `undefined`, `null` or scalars. A parameter or a result can also be a list of them, such as `RegExp[]`. The text and flags of a pattern are unknown, so a match is only known to be some part of the string:

```ts
/** @ensures result === null || text.includes(result) */
export function firstMatch(text: string, pattern: RegExp): string | null {
  const match = text.match(pattern);
  return match ? match[0] : null;
}
```

- Store the result of `text.match(pattern)` or `pattern.exec(text)` in a `const`. Use it as a condition, compare it with `null`, or read `match[0]`, `match[1]` or `match?.[1]`. Each other element than the first is a part of the text or `undefined`, so write `match[1] ?? ''`. The `index` and `length` are unsupported.
- `pattern.test(text)` is an unknown boolean. `text.replace(pattern, by)` and `text.replaceAll(pattern, by)` give an unknown string, which is not longer than `text` if `by` is `''`. A [function as the replacement](#replacement-functions) can take only the match. `text.search(pattern)` is an unknown whole number from -1 to `text.length`.
- Two calls with the same pattern can have different answers, because a call with the `g` or `y` flag changes `lastIndex`. So these calls are unsupported in contracts and callbacks.
- Each of these calls can throw, as with a frozen pattern that has the `g` flag.
- `pattern.source` is an unknown text that is not empty, `pattern.flags` an unknown text, and `pattern.global` and the like unknown booleans. They stay the same for one pattern, also in contracts. Its `lastIndex`, and `split` and `matchAll` with it, are unsupported.
- The proof assumes that the pattern comes from a literal or `new RegExp`. An object of a class that extends `RegExp` can have an `exec` of its own.
- A checked function can pass on its own pattern or a literal, as in `firstMatch(text, /a+/)`. It cannot pass a [top-level constant](#name-a-regular-expression).

A pattern from `new RegExp` with a text that is not constant is just as unknown. The constructor can throw a `SyntaxError`:

```ts
/** @ensures result.length <= text.length */
export function strip(text: string, letters: string): string {
  return text.replace(new RegExp(`[${letters}]+`, 'g'), '');
}
```

If `test` directly follows, a match shows that `text` includes the names of strings in the pattern. The contract has to say that no name has one of the characters `\ ^ $ . * + ? ( ) [ ] { } |`:

```ts
/** @requires /^[a-z]+$/.test(name)
 *  @ensures text.includes(name) || !result */
export function mentions(text: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`).test(text);
}
```

This needs a name outside groups, sets and repetitions, in a pattern without `|` at the top level. With the `i` flag, a match only shows that `text` is at least as long as each name. The argument of `test` must be a name, a property or a string literal.

### Read all matches

With the `g` flag, `s.match(/pattern/g)` is an array with the text of each match, or `null` if there is none:

```ts
/** @ensures (result === 0) === !text.includes('a') */
export function count(text: string): number {
  return (text.match(/a/g) ?? []).length;
}
```

Loop over `s.matchAll(/pattern/g)` to read the groups:

```ts
/** @ensures result.every((name) => name.length > 0) */
export function names(text: string): string[] {
  const found: string[] = [];
  for (const [, name] of text.matchAll(/\{(\w+)\}/g)) found.push(name);
  return found;
}
```

- There is a match exactly if `/pattern/.test(s)`. Each one is a part of the text that the pattern matches. The first three are exact for the patterns whose match [`replace`](#replace-and-split-with-a-regular-expression) knows exactly, without `^` and `$`.
- The pattern can be each one that `test` takes, except one with a [large Unicode property](#unicode-properties). `matchAll` needs a literal in the call.
- In the loop, read `m[0]`, the groups and the named groups as in [search and match](#search-and-match). The head can have a pattern, as in `for (const [whole, name] of ...)`. `m.index` is unsupported.
- Copy the matches with `const all = [...s.matchAll(/pattern/g)]` or `Array.from`. Of the copy, code can read `all.length` and `all[i][0]`, and visit it with `for...of`. In `all[i][1]`, the group needs a fixed distance to the start or the end of the match.
- The array of `match` cannot change. Copy it with `slice` first.

A loop with `exec` visits the same matches:

```js
/**
 * @param {string} text
 * @returns {int}
 * @ensures result >= 0
 */
export function words(text) {
  const pattern = /[a-z]+/g;
  let count = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) count++;
  return count;
}
```

- The pattern is a `const` in the same block as the loop. The loop is its only use, so each run starts at `lastIndex` 0.
- The pattern cannot match the empty string. Such a match does not move `lastIndex`, so the loop would not end.
- The loop does not assign the text. Only the body of the loop reads the match, outside nested functions.

### Read each match

`const it = s.matchAll(/pattern/g)` gives an iterator. You can [collect match lengths](supported/arrays.md#collect-match-lengths) directly with `Array.from`. Each `it.next()` reads the next match, from left to right and without overlaps.

```ts
/** @ensures (result === 0) === !text.includes('`') */
export function firstRun(text: string): number {
  const it = text.matchAll(/`+/g);
  const run = it.next();
  return run.done ? 0 : run.value[0].length;
}
```

The matches are exact, so a run that ``/`+/g`` finds is as long as it can be. After the last match, `done` stays true.

- The pattern is a literal in the call, with the `g` flag. It is one whose match [`replace`](#replace-and-split-with-a-regular-expression) knows exactly, without `^`, `$` or alternatives, and cannot match an empty string. Without the `g` flag, `matchAll` throws.
- The iterator is a `const` that only `it.next()` uses, outside nested functions. Passing it, copying its name, spreading it and `for...of` over it are unsupported. Use `s.matchAll(...)` directly in the loop or the spread instead.
- `it.next()` is the value of a `const`, a statement, or a part of a `return`, an assignment or the test of an `if` that always runs. It is unsupported in `try`, in an argument, in a loop test and to the right of `&&` or `||`.
- Of a result `m`, code can read `m.done`, `m.value[0]` and `m.value?.[0]`. The verifier proves that there is a match for `m.value[0]`. Groups and `m.value.index` are unsupported.
- A loop can read an iterator, but a contract cannot name the text that is left, so the loop needs a bound of its own, such as a counter.

### Replace and split with a regular expression

`s.replace(/pattern/, "literal")` changes the first match, and `s.split(/pattern/)` can be [read](#parts-of-a-split) like a split with a string:

```ts
/** @ensures path === '' || !result.endsWith('/') */
export function withoutSlash(path: string): string {
  return path.replace(/\/+$/, '');
}

/** @ensures !result.includes('/') && path.endsWith(result) */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop()!;
}
```

A match starts as far to the left as it can, and each quantifier takes as much as it can. VerifyScript knows the match exactly for patterns where the choice is clear:

- Characters and classes, each with a greedy quantifier or none. A group with one alternative counts as its parts, as in `/(a)(ab)/`, if it has no quantifier of its own.
- Without `$`, one optional part such as `\s*`, then a part of fixed length, then optional parts, as in `/\s*,\s*/`, `/\s+/` and `/\r?\n/`. The first optional part must not match the character after it. After `^`, all parts can be optional.
- With `^`, a single variable-length part followed by a required delimiter outside its character class. The rest must have fixed length. For example, `name.replace(/^@[^/]+\//, '')` strips an npm scope up to and including the first slash.
- With `$`, a single part as in `/\/+$/`, a fixed length as in `/\.js$/`, or a first part that no later part can match and that is one character or can repeat without a limit, as in `/\.[^.]*$/` and `/a+b+$/`. With both `^` and `$`, any sequence of parts.

`split` takes these patterns without `^` and `$`, and [others](#split-with-a-regular-expression). For `replace`, the result is also exact for these forms:

- Alternatives of which all but the last start with `^`, without the `g` flag, as in `/^0\.?0*|\./`. Each alternative is a pattern from the list above.
- Single characters as alternatives, as in `/a|b/`, which is the same as `/[ab]/`.
- With a string literal as the replacement, any pattern whose match and groups have a [known place](#search-and-match). The replacement can use `$1` to `$9`, `$<name>`, `$&` and `$$`. So `s.replace(/^"(.+)"$/, '$1')` removes the quotes around a text.

`replace` takes every other pattern that [`test`](#regular-expressions) takes, such as `/ab|c/`, `/<.*?>/`, `/(^|&)a/`, `/^a/m` and `/a(?=b)/`. The result then has an unknown part of the string, which the pattern matches, replaced. [Some facts](#computed-replacements) are known of it:

```ts
/** @ensures pem.includes('-') || result === pem */
export function withoutHeader(pem: string): string {
  return pem.replace(/-+BEGIN.*?-+/, '');
}
```

For a pattern with a word boundary, a lookahead, a lookbehind, a backreference or an anchor between other parts, or with a class such as `[^a]` and the `u` flag, the length of a match counts as unknown.

A `$&` or `$1` in the literal gives the text of the match or the group. The text is exact if the match is, and if the group and the parts before it have a fixed length, as in `s.replace(/([ab])(c)/, '$2$1')`.

The `i`, `s` and `u` flags work as in `test`, but with `u` a class such as `[^a]` has no exact match.

With the `g` flag, `replace` and `replaceAll` change every match. The result is exact for a pattern that matches a single text, as in `s.replace(/_/g, '-')`. With a string literal without `$`, it is also exact for one alternative at the start and one at the end, as in `s.replace(/^\/+|\/+$/g, '')`, if neither can match an empty string. For other patterns it is an unknown string, of which [some facts](#computed-replacements) are known. If the replacement is a string literal, there are more:

- how the length can change, from the lengths of the replacement and of the shortest and longest match. `$&` and `$1` count with the length of the match or the group, so `s.replace(/[.*]/g, '\\$&')` is at least as long as `s`.
- the whole result, if the string is a match of the shortest length. So `s.replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')` is `'A-Bc'` for `'ABc'`.
- which characters are left, if the literal has no `$` and the pattern matches each character of a class alone, as `/[<>]/` and `/a+|b|cd/` do. Those are the characters outside the class and those of the replacement. No alternative can match an empty string.

```ts
/** @ensures /^[a-z0-9-]*$/.test(result) */
export function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
```

A contract that needs more, such as `!result.includes('--')` for this function, fails.

### Split with a regular expression

`split` takes the patterns above that have no `^` or `$`, and also alternatives, lazy quantifiers and groups with a quantifier. No match can be empty. Word boundaries, lookaheads, lookbehinds, backreferences and, with the `u` flag, classes such as `[^a]` are unsupported, and a capturing group is unsupported because JavaScript adds its text to the parts. Write `(?:...)` instead. The `g` flag changes nothing.

```ts
/** @ensures !result.includes('\n') && !result.includes('\r') && text.startsWith(result) */
export function firstLine(text: string): string {
  return text.split(/\r\n|\n|\r/)[0];
}
```

The parts are exact if each match starts and ends with a character that is a match by itself, as in `/\r\n|\n|\r/` and `/,|;/`. For other alternatives, such as `/and|or/`, VerifyScript knows that no part has a match, but not which of several matches separates the parts. A failed contract can then show an impossible model.

## Computed replacements

The result of `replace` or `replaceAll` is an unknown string if the replacement contains `$` or is not a string literal, because `$&`, `$1` and other `$` patterns stand for a part of the string. The exception is a [literal with `$1` or `$&`](#replace-and-split-with-a-regular-expression) whose text is known.

```ts
/** @ensures result.startsWith(open) && result.endsWith(close) */
export function wrapAnsi(open: string, close: string, text: string): string {
  if (text.includes(close)) text = text.replaceAll(close, close + open);
  return open + text + close;
}
```

The same holds for `replaceAll` with a pattern that is empty or not a string literal, and for a [regular expression with the `g` flag](#replace-and-split-with-a-regular-expression) that matches more than one text. VerifyScript then knows only that:

- without a match, the result is the string itself. An empty pattern always has a match.
- `replace` changes only the first match, and a replacement without `$` is put there as it is. The text before and after the match stays. For a pattern whose match is not known exactly, that match can be any part of the string that the pattern matches.
- `replaceAll` does not make the string shorter if the pattern is a string and the replacement is at least as long and has no `$`, or if the replacement has the form `(match) => open + match + close`. `replace` with such a function adds at least the length of its other texts, and exactly that if it uses the match once.
- the same call gives the same result.

A failed contract shows a solver model that may be impossible, because the text of the result is unknown.

### Replacement functions

The replacement can be a function, written in the call or with a name:

```ts
const spell = (character: string) => (character === '|' ? 'bar' : 'backslash');

/** @ensures label !== '' || result === ''
 * @ensures implies(label === '|', result === 'bar') */
export const formatLabel = (label: string) => label.replace(/[|\\]/g, spell);

/** @ensures !result.includes('a') */
export const withoutA = (value: string) => value.replace(/a/g, (match) => match.toUpperCase());
```

- The checker checks the body once, for a match and groups of which only what the pattern says is known. It checks preconditions of called functions there too.
- The parameters are the match and the groups. A group that is not in every match can be `undefined`. The parameters after them, which are the index of the match and the whole string, are unsupported.
- Without a match, the result is the string itself.
- The result is exact for a pattern without the `g` flag whose match is exact, and for a pattern with a single text and a function that calls only methods of strings.
- For another pattern with the `g` flag, the text is unknown, except that a match that is as short as it can be and covers the whole string gives the text of the function. If the function has the form `(match) => open + match + close`, the result is also at least as long as the string.
- A function whose body has statements is unsupported inside a method. A contract, an assertion, the test of a loop, an array callback and an optional chain such as `s?.replace` take only the form `(match) => open + match + close`, or the same with one captured run between two delimiters, as in `text.replace(/&(\d+);/g, (match, digits) => '<' + digits + '>')`.

A function with a body in braces can change variables outside it. It then works like a loop with one step for each match:

```ts
/** @ensures result >= 0
 * @ensures path.includes('{') || result === 0 */
export function countParts(path: string): number {
  let count = 0;
  path.replace(/\{\w+\}/g, (match) => {
    count++;
    return match;
  });
  return count;
}
```

The number of matches is unknown, but at most one more than the length of the string. The checker looks for invariants as it does for a loop. After the call, the text of the result is known only if there is no match. Write such a function in the call, and let the call be what the statement evaluates first, outside `try`.

## Upper and lower case

VerifyScript knows these facts about a result `r` of `s.toLowerCase()`, and the matching ones for `s.toUpperCase()`. For an ASCII string the result is exact.

```ts
export function isYes(answer: string): boolean {
  requires(/^[ -~]*$/.test(answer));
  ensures((r: boolean) => r === (answer === 'yes' || answer === 'Yes' || /^yes$/i.test(answer)));
  return answer.toLowerCase() === 'yes';
}
```

- Equal strings give equal results, and `r.toLowerCase() === r`.
- `r` has no letter from `A` to `Z`. It is empty exactly when `s` is empty. It starts or ends with white space only if `s` does.
- If `s` is ASCII, `r` is ASCII with the same length. If `s` also has no letter from `A` to `Z`, `r === s`.
- If `s` is ASCII, these are exact: `r === 'literal'`, `includes`, `startsWith` and `endsWith` with a literal and no position, and `/pattern/.test(r)`.
- A test such as `/^[0-9]{4}$/.test(s.toUpperCase())`, whose regular expression has no letters and nothing outside ASCII, says the same about `s` itself.
- If `s.toLowerCase()` equals an ASCII literal, the input has at least as many UTF-16 code units as that literal, also when the input may have non-ASCII characters. This does not extend to `toUpperCase`.

For up to 16 non-ASCII literals of at most 200 code units, the verifier uses its runtime Unicode tables when the input equals that literal. The output can change length, as in `ß` mapping to `SS`. Other inputs retain the general facts above. The result is also exact for a constant and its characters, as in `LABEL.charAt(0).toUpperCase()` with a constant `LABEL`.

## Languages

The language in `toLocaleLowerCase`, `toLocaleUpperCase` and `localeCompare` has to be a string literal or a constant, `undefined` or absent. The options of `localeCompare` have to be an object literal with constant values. A call that would throw a `RangeError`, for example for an invalid language, is an error.

```ts
/** @ensures implies(a === b, result === 0) */
export function byName(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}
```

- `s.toLocaleLowerCase('en-US')` is `s.toLowerCase()`, and `s.toLocaleUpperCase('en-US')` is `s.toUpperCase()`. The languages with rules of their own are Armenian, Azerbaijani, Dutch, Greek, Lithuanian and Turkish.
- For one of these, and without a language, the result is empty exactly when `s` is empty. If `s` is ASCII, the result has the same length. If `s` also has no letters, the result is `s`.
- `a.localeCompare(b)` is a whole number and never `NaN`. It is 0 if `a === b`, but it can be 0 for different strings too. `b.localeCompare(a)` with the same language and options has the opposite sign. The size of the number and the order of a language are unknown.

## Normal forms

`s.normalize()` means `s.normalize('NFC')`. The other forms are `'NFD'`, `'NFKC'` and `'NFKD'`. The form must be a string literal or a constant that holds one, because any other text throws a `RangeError`.

```ts
/** @ensures text !== '' || result === '' */
export function composed(text: string): string {
  return text.normalize('NFC');
}
```

VerifyScript knows these facts about a result `r`:

- Equal strings give equal results for the same form, and a second call with that form changes nothing.
- `r` is empty exactly when `s` is empty.
- If `s` is ASCII, `r === s`.

The Unicode tables of the engine decide everything else. A normal form can be shorter or longer than `s`, and a string that is not ASCII can have an ASCII one.

## Convert numbers to strings

`String(n)`, `n.toString()`, `` `${n}` ``, `s + n` and `n + s` take every number. They are exact when `n` is a safe integer or a bigint.

```ts
export function label(n: int): string {
  requires(n < 0);
  ensures((r: string) => r.startsWith('-') && r.length >= 2);
  return String(n);
}
```

- The result is the decimal digits with a leading `-` for negatives. `-0` prints as `"0"`, and a bigint has no `n` suffix.
- `String(s)` of a string is `s`. A boolean converts to `"true"` or `"false"`.
- `String(x)` and a template take a value that can be `null` or `undefined`, which has the text `"null"` or `"undefined"`.
- A plain `number` may hold `0.5`, `1e21` or `NaN`, which print with fractions, exponents or letters. The text is exact for `NaN`, the infinities and a number that the program compares `n` with, as in `n === 1.5`. The text of any other number has 1 to 25 characters and agrees across calls on the same value. It starts with `-` exactly when the number is negative. Its first part in `String(n).split('.')` is a whole number with an exponent or without one, and `Number(String(n))` is `n`, or 0 for `-0`.
- On an `int`, or a number that the program tests with `Number.isSafeInteger(n)`, `n.toString(radix)` prints exact digits in the given base. The radix must be a literal from 2 to 36. The same holds for a `bigint` within the safe integers, and a larger one has digits of the base that are not known. Letters are lowercase. For example, `(-31).toString(16)` is `"-1f"`. Different integers have different texts in the same base. NaN, the infinities and the minus sign are exact too. JavaScript leaves the digits of a fraction and of a number beyond the safe integers to the engine. So for any other number, the checker knows only that they are not empty, and the text of each safe integer that the program compares the number with. So a contract can say that `Math.random().toString(36)` is not empty.
- `toString()` on an object or on a value that can be `null` or `undefined` is unsupported, because `null` and `undefined` have no methods. Check for them first.
- `n.toFixed()` and `n.toFixed(digits)` produce a nonempty string, even for NaN or infinity. For constant inputs and precision the checker uses the host’s binary64 formatting, so it can prove `(1.25).toFixed(1) === "1.3"`. The text is also exact where the number and the precision each equal a constant. The constants come from the choices that a value has, as in `x.toFixed(short ? 0 : 1)`, and from comparisons with `===`, `!==`, `Object.is` or `switch` in the code and the contracts, as in `@requires x === 1.25`. The checker uses at most 8 constants for each. For other values, and inside quantifiers and array callbacks, the digits remain unspecified. The checker verifies that the precision is from 0 to 100 after truncating toward zero. An omitted precision or NaN means zero.
- `n.toExponential(digits)` and `n.toPrecision(digits)` work in the same way. For a finite number, `toExponential` gives exactly one `e`, with a sign and digits after it, and a `-` in front exactly when the number is negative. The digits must be from 0 to 100 for `toExponential` and from 1 to 100 for `toPrecision`, so NaN is out of range for `toPrecision`. You can omit them. For NaN and the infinities the text is exact, and JavaScript does not look at the digits.
- `Number(s)`, also written `+s`, is 0 if `s` is empty or has only white space. For a string that the function or its contract names, with at most 20 digits, it is the number that JavaScript reads. Any other string gives an unknown number, which can be NaN. Equal strings give the same number, and a string with the form of a decimal number does not give NaN.
- `Number(s).toString()` and `String(Number(s))` print a number that JavaScript read from a string `s`. The text is exact for a constant `s` with at most 20 digits. For example, a contract can say that `Number(n.toPrecision(4)).toString()` is not empty.

## Decode a URI component

`decodeURIComponent(value)` keeps text without a percent sign unchanged. Other inputs may throw a `URIError`. A normal return has at most the input length. The verifier leaves the decoded characters unspecified when an escape occurs. Use the call in executable code. It can be in a callback, as in `parts.map((part) => decodeURIComponent(part))`.

## Encode a URI component

`encodeURIComponent(value)` accepts one string. The verifier knows that the result contains no raw query delimiters such as `&`, `=` or `#`, has at least the input length, and equals the input if every character can be left unescaped. The escape of a single ASCII character is exact:

```js
/**
 * @param {string} value
 * @returns {string}
 * @ensures implies(value === ' ', result === '+')
 */
export function encode(value) {
  return encodeURIComponent(value).replace(/%20/g, '+');
}
```

For any other input the percent escapes are not computed. An unpaired surrogate can throw a `URIError`, so these guarantees apply on normal return. The callback of an array method can call it, as in `path.split('/').map((part) => encodeURIComponent(part)).join('/')`. There the verifier does not know that the result is at least as long as the input, nor the escape of a single character. Calls inside contracts are unsupported.

## Turn a value into JSON

`JSON.stringify(x)` takes a string, a number, a boolean, `null` or an object literal of such values, in a function and in a method. Its result is never empty. `NaN`, `Infinity` and `-Infinity` give `'null'`, and any other number gives the text of `String(x)`:

```ts
export class Tally {
  count = 0;

  /** @ensures result.length > 0 && implies(Number.isNaN(this.count), result === 'null') */
  toJSON(): string {
    return JSON.stringify(this.count);
  }
}
```

- **Strings:** the result has a quote at each end, and its length is from `x.length + 2` to `6 * x.length + 2`. A text without quotes, backslashes, control characters and surrogates stays as it is. Different texts give different results.
- **Object literals:** write the object in the call, as in `JSON.stringify({ x: point.x, name })`. The result has each field in the order of the code. An object literal can contain another one.

Other objects, arrays, bigints and values that can be `null` or `undefined` are unsupported, and so are a replacer and an indent. An object can have a `toJSON` method or more fields than its type, a bigint throws, and a field that is `undefined` is left out. Spreads, computed names, names that are whole numbers and `__proto__` are unsupported in the object literal.

## The longest string

VerifyScript assumes that a string has fewer than 2^32 characters, which is also the limit for the elements of an array. So `s.length + 10` is a safe integer:

```ts
/** @ensures result.length === text.length + 10 */
export function yellow(text: string): string {
  return '\u001b[33m' + text + '\u001b[39m';
}
```

The limit holds for every string that the code has: parameters, fields, elements, `Map` values and the results of operations and calls. Real engines stop below 2^31. `+`, templates, `repeat`, `padStart`, `padEnd`, `replace` and `replaceAll` throw a `RangeError` where the result would be longer. As after a [`throw`](supported/statements.md#functions-that-throw), the code that follows does not run, and postconditions hold whenever the function returns. The report does not say `May throw` for this.

- After code that reads `(s + s).length`, a proof can use that `s` has fewer than 2^31 characters. The limit is used only for strings whose length the code or a contract reads, and only if the proof fails without it.
- If every permitted input makes a string that is too long, as in `'ab'.repeat(2 ** 40).length`, the check fails with `Every permitted input throws, so the postconditions say nothing`. If only some inputs do, the postconditions say nothing about those.
- An array callback can use that `s.length + 10` is a safe integer, but nothing else from the limit, so `xs.every((x) => x.length < 2 ** 32)` cannot be proved.
- A string that only a contract, an assertion, a lemma or a `ghost const` makes never exists at run time, so it has no limit. `@ensures s.repeat(100).length >= 0` says nothing about the length of `s`. Lemmas cannot use the limit for their parameters either.
- A build erases assertions, so an assertion or a lemma cannot call a function whose proof uses the limit, itself or in a call. The same applies to a function that returns a spread of a parameter or the parts of a `split`, or passes them to another function, because JavaScript throws for an array that is too long as well. Store the result in a `const` and use that in the assertion:

```text
Only code that runs can call label, which throws if a string or an array gets too long. An assertion can use a const with the result
```

## Limits

- The checker never treats an inconclusive answer as success. These can exceed the solver budget and report an inconclusive result:
  - quantified string properties, and prefix facts about slices of concatenations, such as `label.startsWith(result.slice(0, -1))`. Restate them as equalities between slices where possible, as in [the truncation](#check-a-truncation).
  - membership in a pattern mixed with other string operations, for example deriving `s.endsWith(".com")` from `/^[a-z]+@[a-z]+\.com$/.test(s)`.
  - facts that mix the digits of a symbolic integer with other string operations. Bounding the sign helps: a length bound on `String(n)` proves or fails quickly for `n < 0`, but may be inconclusive across both signs.
- Strings work in every numeric mode. Lengths and indices are safe integers, and in float64 mode they widen to binary64. A comparison of a length with an integer literal, with a sum of lengths and literals, as in `result.length === a.length + b.length + 2`, or with a difference of two of them, as in `a.length - 1`, stays an exact integer comparison.
- Index arithmetic on binary64 parameters requires converting the result back to an integer, which is often inconclusive. In mixed mode, declare index parameters as `int`.
- Each string that a parameter holds has at most 2<sup>53</sup> - 1 code units. About a string that the code makes, the checker knows this only where it uses [the limit](#the-longest-string). Actual engines throw at much smaller lengths. As with memory limits, that failure is outside the model.
