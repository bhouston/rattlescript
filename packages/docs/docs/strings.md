# Strings

VerifyScript checks string code as JavaScript runs it, in UTF-16 code units. This page lists the supported operations and what a proof knows about each result.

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

Strings work in TypeScript, JSDoc and `.vts` files, also in contracts. Counterexamples print strings as JavaScript literals, with `\uXXXX` escapes for non-printable code units and surrogates. [Common functions](common-functions.md) has more string examples, such as masking a card number.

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

- The index of `charAt`, `charCodeAt` and `codePointAt` can be any number. JavaScript drops its fraction and takes `NaN` as 0. Other numeric arguments must be safe integers. Declare positions as `int`. A helper can calculate one in a `number` parameter or result, such as a position limited to `0..s.length`. Its contract must say when it returns its argument, for example `implies(low <= x && x <= high, result === x)`, and the caller must require `Number.isSafeInteger(x)`.
- The separator of `split` is any string or a [regular expression](#split-with-a-regular-expression). A top-level `const` whose text VerifyScript can calculate, such as `'-' + '-'`, counts as a literal.
- To visit code units, use an index in a `while` loop or a [counted `for` loop](vts/loops.md#loop-with-for-and-forof). `for...of` [visits code points](#visit-each-character) instead.
- Other string methods report `String method X is unsupported`. One of these is `isWellFormed`. `x?.toString()` is rejected too.
- Inside a quantifier or an array callback, fewer methods work. The others report `String method X is unsupported in a quantifier or an array callback`. These include `trim`, `toLowerCase`, `toUpperCase`, `localeCompare`, `normalize`, `padStart` and `padEnd`.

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

- An element has one code unit, or two for a pair of surrogates such as `'😀'`. So the number of elements can be less than `text.length`.
- `[...text]` and `Array.from(text)` give the same elements as an array of strings.
- The verifier knows that each element is a part of the text, but not which element is at a later index. For that, read `text[i]` in a counted loop.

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
- `const [name, value = ''] = line.split('=')` reads the parts one by one. A name without a default can be `undefined`, except the first one.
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

Of a part at a variable index, VerifyScript knows that it occurs in the string and has no match of the separator.

For another use, give the array a name first, except in a checked call such as `count(text.split(' '))`, `for (const word of line.split(' '))`, a `return`, a spread and a chain that is returned or stored in a `const`, such as `return line.split(',').filter((part) => part !== '')`.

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

- The value of `parts.shift()` is `undefined` if no part is left. Handle that case, as in `parts.shift() ?? ''`.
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

`join` with another separator replaces each match, so `s.split('/').join('-')` is the same as `s.replaceAll('/', '-')`. The separator of the split must be a string literal that is not empty, and the array must be the whole split. The other separator can be any string, and a `$` in it has no special meaning. After `slice`, `map` or `filter`, or for a split with a limit or a regular expression, only the facts about [`join` of any array](vts/collections.md#search-copy-and-join-arrays) are known. After `slice` and `filter`, the text is also known to be no longer than the string if the other separator is not longer than each match of the first one.

### Limits of a split

- VerifyScript does not know how the parts add up to the string. A failed contract about parts beyond those above can show an impossible model.
- If two matches of the separator can overlap, as those of `'aa'` in `'aaa'` can, VerifyScript knows of the last part only that it ends the string and has no match. The same holds for a separator that is a variable.
- The precondition of a function cannot search in a split, as in `s.split(',').includes('a')`.

## Regular expressions

`/pattern/flags.test(s)` is checked exactly when the receiver is a regular-expression literal, or a [constant](#name-a-regular-expression) that holds one, and the pattern is one of the supported ones below.

```ts
export function joinSlug(a: string, b: string): string {
  requires(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b));
  ensures((r: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r) && !/--/.test(r));
  return a + '-' + b;
}
```

Import `requires` and `ensures` from `@verifyscript/core` to check this function. Join with `'--'` instead and the checker reports `a = "0", b = "0"`.

As in JavaScript, the pattern matches UTF-16 code units, or code points with the `u` flag, and without anchors it succeeds if any substring matches, so `/[0-9]+/.test(s)` does not imply `/^[0-9]+$/.test(s)`.

**Supported patterns**

- Literal characters, the escapes `\t \n \v \f \r \0 \xHH \uHHHH`, escaped syntax characters, `\d \D \w \W \s \S` and `.`.
- Character classes with ranges and negation.
- Groups `(...)`, `(?<name>...)` and `(?:...)`, and alternation.
- The greedy or lazy quantifiers `*`, `+`, `?`, `{m}`, `{m,}` and `{m,n}` with counts up to 1000.
- `^` and `$`, also inside groups, as in `/(^|,)a(,|$)/`.
- Word boundaries `\b` and `\B`, as in `/\bimport\b/`.
- Lookahead `(?=...)` and `(?!...)`, as in `/^(?!00)[0-9]{2}$/`.
- Lookbehind `(?<=...)` and `(?<!...)`, as in `/(?<=^|: )[a-z]+/`.
- A backreference such as `\1` to a group that is always matched before it, as in `/^\d+([-:])\d+\1\d+$/`.

**Supported flags**

- `s`, so that `.` matches every code unit.
- `m`, so that `^` and `$` also match next to a line terminator.
- `i`, with UTF-16 case pairs, including `é` and `É`.
- `u`, so that `.` and `[^a]` match a whole surrogate pair, and with the escapes `\u{...}` and `\p{...}`. See [Unicode properties](#unicode-properties).

**Rejected**

Everything else reports `Unsupported regular expression`:

- The `g` and `y` flags on `test` of a literal or in a contract, because the answer depends on `lastIndex`. A constant with such a flag has [rules of its own](#patterns-with-a-lastindex). Also the `v` and `d` flags.
- Modifiers such as `(?i:...)`, `\p{...}` without the `u` flag, `\cX`, octal escapes and an escape of a character that needs none, as in `\q`.
- An anchor, a word boundary, a lookahead or a lookbehind in a group that can repeat, as in `/(?:(?!--).)*/`.
- A regular expression in a local variable, unless the code [only tests it](#choose-between-regular-expressions) or [runs `exec` with it in a loop](#read-all-matches), and the properties of a regular expression other than [`source`](#name-a-regular-expression).

### Unicode properties

A property of few ranges of characters, such as `\p{ASCII}` or `\p{White_Space}`, is exact. A property has the characters that it has in the Node.js version that runs `vsc`.

A class with a property of more than 16 ranges, such as `\p{L}`, is exact up to U+00FF. Above that, the answer is known for some characters only. A claim about another character fails with a counterexample that can be impossible.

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

- A regular expression is an object that other code can change. So the file cannot export the constant or use it in any other way, and the file needs an `import` or `export` of its own.
- The constant can hold `new RegExp(text, flags)` if VerifyScript can calculate both texts from literals and earlier constants, as in ``new RegExp(`^(?:${words.join('|')})$`)``.
- To export a pattern, write `export const slug = Object.freeze(/^[a-z]+$/)`, without the `g` or `y` flag. Functions in other files can then use it. `Object.freeze` does not stop the old method [`compile`](verification.md#changes-to-built-ins-prototypes-and-methods), so no file that the check reads can use `slug` in another way, such as `const other = slug` or `find(slug)`.
- An isolated JavaScript check can read imported booleans and frozen objects of scalar literals. A regular expression stays mutable even when its binding is a `const`. Another consumer can replace its `test` method. If all consumers are known, check the modules together with `vsc check main.js --closed-regex-imports`.
- `vsc check -p tsconfig.json --closed-regex-imports` lets a file export a pattern that is not frozen, for a static named import such as `import { slug as segment } from './constants.js'`. The API option is `closedRegexImports: true`. This assumes that every consumer is in the checked program. Do not use it when a plugin or external package can reach the pattern. The assumption appears in `--assumptions` and `--evidence`.
- If a file that the check reads has the name `compile`, `setPrototypeOf`, `__proto__`, `defineProperties`, a symbol such as `Symbol.replace` or the text `'flags'`, the code has to show that `s` in a call such as `s.search(slug)` is a string. A parameter with the type `string` of a function with a contract shows it.
- An `--isolated` function can use a constant that the file does not export. The check then trusts that other code of the file passes the constant only to methods of strings, unless the file has one of the names above.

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

- After `word.lastIndex = 0`, the result is exact if the call is the first work of the next statement, as in `word.lastIndex = 0; return word.test(text)`.
- After another assignment, the result is `false` if the pattern matches nowhere in the text, and otherwise unknown.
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

- The forms are `(strict ? re : other).test(s)`, `patterns[key].test(s)`, and a `const` in the function with one of these values.
- The key must be the name of a field. For a key of the type `string`, test `Object.hasOwn(patterns, key)` first.
- The file cannot export the object, and can use it only in a `test`, `key in patterns`, `Object.hasOwn(patterns, key)` or `Object.keys(patterns)`.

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
- A group that an alternative or a quantifier such as `?` can leave out is a string or `undefined`, as in `/^(a)?b$/`. Write `match[1] ?? ''` for such a group.
- The text of a group is exact if everything between it and `^`, and between it and `$`, has a fixed width. So all groups of `/^(\d{4})-(\d{2})$/` are exact, and none of `/^(a+)(b+)$/`. Every other group is only known to be a part of the text.
- `index` and `length` are unsupported.

`s.search(/pattern/)` is the index of the first match in UTF-16 code units, or `-1`:

```ts
/** @ensures !/[?#]/.test(result) && url.startsWith(result) */
export function path(url: string): string {
  const end = url.search(/[?#]/);
  return end < 0 ? url : url.slice(0, end);
}
```

The index is exact for the patterns whose match [`replace`](#replace-and-split-with-a-regular-expression) knows exactly. For other patterns, such as `/a|b/`, it is exactly `-1` if there is no match, and otherwise only known to be from `0` to `s.length`.

Without a name for the result, `s.match(/pattern/)` is supported where code asks whether there is a match, as in `if (s.match(/a/))`. A function can also return the call, as in `return /[.!?]/.exec(s)`. The contract and a caller then only know whether the result is `null`.

### Match a pattern from a caller

A parameter, result or local of a top-level function can have the type `RegExp`. The text and flags of the pattern are unknown, so a match is only known to be some part of the string:

```ts
/** @ensures result === null || text.includes(result) */
export function firstMatch(text: string, pattern: RegExp): string | null {
  const match = text.match(pattern);
  return match ? match[0] : null;
}
```

- Store the result of `text.match(pattern)` or `pattern.exec(text)` in a `const` and read it as in [search and match](#search-and-match). Each element after the first is a part of the text or `undefined`.
- `pattern.test(text)` is an unknown boolean, `text.replace(pattern, by)` an unknown string, which is not longer than `text` if `by` is `''`, and `text.search(pattern)` an unknown whole number from -1 to `text.length`.
- Two calls with the same pattern can have different answers, because a call with the `g` or `y` flag changes `lastIndex`. So these calls are unsupported in contracts and callbacks. Each call can also throw.
- `split` and `matchAll` with such a pattern, and its `lastIndex`, are unsupported.
- The proof assumes that the pattern comes from a literal or `new RegExp`. An object of a class that extends `RegExp` can have an `exec` of its own.
- A checked function can pass on its own pattern or a literal, as in `firstMatch(text, /a+/)`. It cannot pass a [top-level constant](#name-a-regular-expression).

A pattern from `new RegExp` with a text that is not constant is as unknown, and the constructor can throw a `SyntaxError`:

```ts
/** @ensures result.length <= text.length */
export function strip(text: string, letters: string): string {
  return text.replace(new RegExp(`[${letters}]+`, 'g'), '');
}
```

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

- There is a match exactly if `/pattern/.test(s)`. Each one is a part of the text that the pattern matches.
- In the loop, read `m[0]`, the groups and the named groups as in [search and match](#search-and-match). `m.index` is unsupported.
- `matchAll` needs a literal in the call.
- Copy the matches with `const all = [...s.matchAll(/pattern/g)]` or `Array.from`. The array of `match` cannot change. Copy it with `slice` first.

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

The pattern is a `const` in the same block as the loop, and the loop is its only use. The pattern cannot match the empty string, because the loop would not end.

### Read each match

`const it = s.matchAll(/pattern/g)` gives an iterator, and each `it.next()` reads the next match, from left to right and without overlaps.

```ts
/** @ensures (result === 0) === !text.includes('`') */
export function firstRun(text: string): number {
  const it = text.matchAll(/`+/g);
  const run = it.next();
  return run.done ? 0 : run.value[0].length;
}
```

- The pattern is a literal in the call, with the `g` flag, whose match [`replace`](#replace-and-split-with-a-regular-expression) knows exactly, without `^`, `$` or alternatives. It cannot match an empty string.
- The iterator is a `const` that only `it.next()` uses. To loop over or spread the matches, use `s.matchAll(...)` directly [in the loop or the spread](#read-all-matches).
- Of a result `m`, code can read `m.done`, `m.value[0]` and `m.value?.[0]`. Groups and `m.value.index` are unsupported.

You can also [collect match lengths](supported/arrays.md#collect-match-lengths) with `Array.from`.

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

A match starts as far to the left as it can, and each quantifier takes as much as it can. The result is exact for patterns where that choice is clear:

- Characters and classes, each with a greedy quantifier or none, as in `/\s+/`, `/\r?\n/` and `/\s*,\s*/`.
- A pattern anchored with `^` whose only part of variable length is followed by a delimiter outside its class, as in `name.replace(/^@[^/]+\//, '')`.
- A pattern anchored with `$`, as in `/\/+$/`, `/\.js$/` and `/\.[^.]*$/`.
- Single characters as alternatives, as in `/a|b/`, which is the same as `/[ab]/`.

With a string literal as the replacement, the result is also exact for a pattern whose match and groups have a [known place](#search-and-match). The replacement can use `$1` to `$9`, `$<name>`, `$&` and `$$`. So `s.replace(/^"(.+)"$/, '$1')` removes the quotes around a text.

`replace` takes every other pattern that [`test`](#regular-expressions) takes, such as `/ab|c/`, `/<.*?>/` and `/a(?=b)/`. The result then has an unknown part of the string, which the pattern matches, replaced. [Some facts](#computed-replacements) are known of it:

```ts
/** @ensures pem.includes('-') || result === pem */
export function withoutHeader(pem: string): string {
  return pem.replace(/-+BEGIN.*?-+/, '');
}
```

With the `g` flag, `replace` and `replaceAll` change every match. The result is exact for a pattern that matches a single text, as in `s.replace(/_/g, '-')`, and, with a string literal without `$`, for one alternative at the start and one at the end, as in `s.replace(/^\/+|\/+$/g, '')`. For other patterns it is an unknown string. If the replacement is a string literal, VerifyScript still knows:

- how the length can change, from the lengths of the replacement and of the shortest and longest match. So `s.replace(/[.*]/g, '\\$&')` is at least as long as `s`.
- which characters are left, if the literal has no `$` and the pattern matches each character of a class alone, as `/[<>]/` and `/a+|b|cd/` do. Those are the characters outside the class and those of the replacement.

```ts
/** @ensures /^[a-z0-9-]*$/.test(result) */
export function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
```

A contract that needs more, such as `!result.includes('--')` for this function, fails.

### Split with a regular expression

`split` takes the exact patterns above that have no `^` or `$`, and also alternatives, lazy quantifiers and groups with a quantifier. No match can be empty. Word boundaries, lookaheads, lookbehinds and backreferences are unsupported. A capturing group is unsupported because JavaScript adds its text to the parts. Write `(?:...)` instead.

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
- `replace` changes only the first match, and a replacement without `$` is put there as it is. The text before and after the match stays.
- `replaceAll` does not make the string shorter if the pattern is a string and the replacement is at least as long and has no `$`.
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

- The checker checks the body once, for any match that the pattern allows.
- The parameters are the match and the groups. A group that is not in every match can be `undefined`. The index of the match and the whole string are unsupported as parameters.
- Without a match, the result is the string itself.
- The result is exact for a pattern without the `g` flag whose match is exact, and for a pattern with a single text and a function that calls only methods of strings. Otherwise the text is unknown.
- A contract, an assertion, the test of a loop and an array callback take only the form `(match) => open + match + close`.

A function with a body in braces can change variables outside it, as in a counter of matches. It then works like a loop with one step for each match, and the checker looks for invariants as it does for a loop. Write such a function in the call.

## Upper and lower case

For an ASCII string, the result of `s.toLowerCase()` and `s.toUpperCase()` is exact.

```ts
export function isYes(answer: string): boolean {
  requires(/^[ -~]*$/.test(answer));
  ensures((r: boolean) => r === (answer === 'yes' || answer === 'Yes' || /^yes$/i.test(answer)));
  return answer.toLowerCase() === 'yes';
}
```

For any string, VerifyScript knows these facts about a result `r` of `s.toLowerCase()`, and the matching ones for `s.toUpperCase()`:

- Equal strings give equal results, and `r.toLowerCase() === r`.
- `r` has no letter from `A` to `Z`. It is empty exactly when `s` is empty.
- A test such as `/^[0-9]{4}$/.test(s.toUpperCase())`, whose regular expression has no letters and nothing outside ASCII, says the same about `s` itself.

Outside ASCII the output can change length, as in `ß` mapping to `SS`.

## Languages

The language in `toLocaleLowerCase`, `toLocaleUpperCase` and `localeCompare` has to be a string literal or a constant, `undefined` or absent. The options of `localeCompare` have to be an object literal with constant values.

```ts
/** @ensures implies(a === b, result === 0) */
export function byName(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}
```

- `s.toLocaleLowerCase('en-US')` is `s.toLowerCase()`, and `s.toLocaleUpperCase('en-US')` is `s.toUpperCase()`. The languages with rules of their own are Armenian, Azerbaijani, Dutch, Greek, Lithuanian and Turkish. For these, less is known of the result.
- `a.localeCompare(b)` is a whole number and never `NaN`. It is 0 if `a === b`, but it can be 0 for different strings too. `b.localeCompare(a)` with the same language and options has the opposite sign. The size of the number and the order of a language are unknown.

## Normal forms

`s.normalize()` means `s.normalize('NFC')`. The other forms are `'NFD'`, `'NFKC'` and `'NFKD'`. The form must be a string literal or a constant that holds one.

VerifyScript knows these facts about a result `r`:

- Equal strings give equal results for the same form, and a second call with that form changes nothing.
- `r` is empty exactly when `s` is empty.
- If `s` is ASCII, `r === s`.

Nothing else is known. A normal form can be shorter or longer than `s`.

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
- `n.toFixed(digits)` produces a nonempty string. The text is exact where the number and the digits are constants, as in `(1.25).toFixed(1) === "1.3"`. For other values the digits are unknown. The checker verifies that the digits are from 0 to 100.
- `n.toExponential(digits)` and `n.toPrecision(digits)` work in the same way. For a finite number, `toExponential` gives exactly one `e`, with a sign and digits after it, and a `-` in front exactly when the number is negative. The digits must be from 0 to 100 for `toExponential` and from 1 to 100 for `toPrecision`, so NaN is out of range for `toPrecision`. You can omit them. For NaN and the infinities the text is exact, and JavaScript does not look at the digits.
- `Number(s)`, also written `+s`, is 0 if `s` is empty or has only white space. For a string that the function or its contract names, with at most 20 digits, it is the number that JavaScript reads. Any other string gives an unknown number, which can be NaN. Equal strings give the same number, and a string with the form of a decimal number does not give NaN.
- `Number(s).toString()` and `String(Number(s))` print a number that JavaScript read from a string `s`. The text is exact for a constant `s` with at most 20 digits. For example, a contract can say that `Number(n.toPrecision(4)).toString()` is not empty.

## Decode a URI component

`decodeURIComponent(value)` keeps text without a percent sign unchanged. Other inputs may throw a `URIError`. A normal return has at most the input length. The verifier leaves the decoded characters unspecified when an escape occurs. Use the call in executable code. It can be in a callback, as in `parts.map((part) => decodeURIComponent(part))`.

## Encode a URI component

`encodeURIComponent(value)` accepts one string. The verifier knows that the result contains no raw query delimiters such as `&`, `=` or `#`, has at least the input length, and equals the input if every character can be left unescaped. The escape of a single ASCII character is exact. For any other input the percent escapes are not computed. An unpaired surrogate can throw a `URIError`, so these guarantees apply on normal return. The callback of an array method can call it, as in `path.split('/').map((part) => encodeURIComponent(part)).join('/')`. There the verifier does not know that the result is at least as long as the input, nor the escape of a single character. Calls inside contracts are unsupported.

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

- **Strings:** the result has a quote at each end, and its length is from `x.length + 2` to `6 * x.length + 2`. A text without quotes, backslashes, control characters and surrogates stays as it is.
- **Object literals:** write the object in the call, as in `JSON.stringify({ x: point.x, name })`. The result has each field in the order of the code.

Other objects, arrays, bigints, values that can be `null` or `undefined`, a replacer and an indent are unsupported.

## The longest string

VerifyScript assumes that a string has fewer than 2^32 characters, which is also the limit for the elements of an array. So `s.length + 10` is a safe integer:

```ts
/** @ensures result.length === text.length + 10 */
export function yellow(text: string): string {
  return '\u001b[33m' + text + '\u001b[39m';
}
```

Real engines stop below 2^31. `+`, templates, `repeat`, `padStart`, `padEnd`, `replace` and `replaceAll` throw a `RangeError` where the result would be longer. As after a [`throw`](supported/statements.md#functions-that-throw), the code that follows does not run, and postconditions hold whenever the function returns. The report does not say `May throw` for this.

- If every permitted input makes a string that is too long, as in `'ab'.repeat(2 ** 40).length`, the check fails with `Every permitted input throws, so the postconditions say nothing`.
- A string that only a contract, an assertion, a lemma or a `ghost const` makes never exists at run time, so it has no limit.
- A build erases assertions, so an assertion or a lemma cannot call a function whose proof uses the limit. Store the result in a `const` and use that in the assertion:

```text
Only code that runs can call label, which throws if a string or an array gets too long. An assertion can use a const with the result
```

## Limits

The checker never treats an inconclusive answer as success. These can exceed the solver budget and report an inconclusive result:

- Quantified string properties, and prefix facts about slices of concatenations, such as `label.startsWith(result.slice(0, -1))`. Restate them as equalities between slices where possible, as in [the truncation](#check-a-truncation).
- Membership in a pattern mixed with other string operations, for example deriving `s.endsWith(".com")` from `/^[a-z]+@[a-z]+\.com$/.test(s)`.
- Facts that mix the digits of an unknown integer with other string operations. Bounding the sign helps.
- Index arithmetic on plain `number` parameters. Declare index parameters as `int`.
