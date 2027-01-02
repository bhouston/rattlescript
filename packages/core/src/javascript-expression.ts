import { arrayName, children, elementName, errorChecks, isConversion, sourceNames, type Expr } from '@verifyscript/ir';

/** Whether an expression reads an array of records by a name that a callback around it gives to something else. */
const hidesRecords = (e: Expr, names: (string | undefined)[]): boolean =>
  (e.kind === 'index' && e.name.includes('[]') && names.some((n) => n && sourceNames(n) === arrayName(e.name))) ||
  children(e).some((child) => hidesRecords(child, names));

interface Names {
  read(name: string): string | undefined;
  /** Guards see records, while a replay witness can supply an array of a single projected field. */
  arrays: 'records' | 'columns';
  local(name: string, fresh: string): string;
}

/** Print the executable part of a contract. An unresolved name or an erased call prevents emission. */
export function javascriptExpression(names: Names, global: 'globalThis.' | '') {
  const records = names.arrays === 'records';
  function print(e: Expr, scope: ReadonlyMap<string, string>, depth = 0): string | undefined {
    const predicate = (inner: Expr) => print(inner, scope, depth);
    const read = (name: string) => scope.get(name) ?? names.read(name);
    const arrayOf = (name: string) => read(records ? arrayName(name) : name);
    // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
    switch (e.kind) {
      case 'literal':
        if (e.value === -Infinity) return `(-${global}Infinity)`;
        if (typeof e.value === 'number' && !Number.isFinite(e.value)) return `${global}${e.value}`;
        if (Object.is(e.value, -0)) return '(-0)';
        if (typeof e.value === 'string') return JSON.stringify(e.value);
        return String(e.value) + (typeof e.value === 'bigint' ? 'n' : '');
      case 'apply': {
        const field = /^#function-field ([a-zA-Z_$][\w$]*\.[a-zA-Z_$][\w$]*)$/.exec(e.name)?.[1];
        return field && read(field);
      }
      case 'var':
        return read(e.name);
      case 'array':
        return e.of || e.name.includes('[]') ? undefined : read(e.name);
      case 'length': {
        const array = arrayOf(e.name);
        return array && array + '.length';
      }
      case 'count': {
        const array = predicate(e.array);
        return array && array + '.length';
      }
      case 'index': {
        const i = predicate(e.index);
        const array = read(e.name);
        return i && array && (records ? elementName(array, i) : `(${array})[${i}]`);
      }
      case 'quantifier': {
        // The type of the elements of an array. The checks before this one have found that each is there.
        if (
          e.name !== '#element' ||
          e.upper.kind !== 'length' ||
          e.op !== 'forall' ||
          e.lower.kind !== 'literal' ||
          e.lower.value !== 0
        )
          return;
        const array = arrayOf(e.upper.name);
        const index = '__verifyscript_i';
        const body = print(e.body, new Map(scope).set(e.name, index), depth + 1);
        if (!array || !body) return;
        return `${global}Array.prototype.every.call(${array}, (__verifyscript_cell, __verifyscript_i) => ${body})`;
      }
      case 'convert':
        return predicate(e.operand);
      case 'coerce': {
        const value = predicate(e.operand);
        return value && `${global}${e.to === 'string' ? 'String' : 'Number'}(${value})`;
      }
      case 'test': {
        if (!e.operand) return `(typeof ${e.of} !== "undefined")`;
        const value = predicate(e.operand);
        if (!value) return;
        if (e.test === 'typeof') return `(typeof ${value} === ${JSON.stringify(e.of)})`;
        if (e.test === 'isView') return `${global}ArrayBuffer.isView(${value})`;
        return e.test === 'isArray' ? `${global}Array.isArray(${value})` : `(${value} instanceof ${global}${e.of})`;
      }
      case 'lengthOf': {
        const value = predicate(e.operand);
        return value && `(${value}).length`;
      }
      case 'elementOf': {
        const value = predicate(e.operand);
        const index = predicate(e.index);
        return value && index && `(${value})[${index}]`;
      }
      case 'date': {
        if (e.of !== 'time' && e.of !== 'new') return;
        const value = predicate(e.operand);
        return (
          value && `${global}Date.prototype.getTime.call(${e.of === 'new' ? `new ${global}Date(${value})` : value})`
        );
      }
      case 'unary': {
        const value = predicate(e.operand);
        return value && `(${e.op}(${value}))`;
      }
      case 'binary': {
        const a = predicate(e.left);
        const b = predicate(e.right);
        if (!a || !b) return;
        return e.op === 'is' ? `${global}Object.is(${a}, ${b})` : `(${a} ${e.op} ${b})`;
      }
      case 'conditional': {
        const a = predicate(e.test);
        const b = predicate(e.yes);
        const c = predicate(e.else);
        return a && b && c && `(${a} ? ${b} : ${c})`;
      }
      case 'binding': {
        const value = predicate(e.value);
        const local = names.local(e.name, 'local' + depth);
        const body = print(e.body, new Map(scope).set(e.name, local), depth + 1);
        return value && body && `((${local}) => ${body})(${value})`;
      }
      case 'string': {
        const [receiver, ...args] = e.args.map(predicate);
        if (!receiver || args.includes(undefined)) return;
        if (e.method === 'test') return `${e.regex}.test(${receiver})`;
        // A replacement with a callback, whose text is not here.
        if (args.length > 2 || /^replace(?:Capture|By|AllBy)$/.test(e.method)) return;
        if (e.regex) args[0] = e.regex + (e.method === 'replaceAll' ? 'g' : '');
        if (['encodeURIComponent', 'decodeURIComponent', 'match', 'afterMatch'].includes(e.method)) return;
        if (e.method === 'radixText') return `(${receiver}).toString(${args[0]})`;
        if (e.method === 'fromCharCode' || e.method === 'fromCodePoint')
          return `${global}String.${e.method}(${[receiver, ...args].join(', ')})`;
        if (e.method === 'String') return `${global}String(${receiver})`;
        if (e.method === 'quote') return `${global}JSON.stringify(${receiver})`;
        if (e.method === 'length') return `${receiver}.length`;
        if (e.method === 'index') return `${receiver}[${args[0]}]`;
        if (e.method === 'split') return `${receiver}.split(${args[0]})${args[1] === '-1' ? '.pop()' : `[${args[1]}]`}`;
        if (e.method === 'split().length') return `${receiver}.split(${args[0]}).length`;
        return `${receiver}.${e.method}(${args.join(', ')})`;
      }
      case 'parts': {
        const [text, separator, limit] = [e.operand, e.separator, e.limit].map((x) => x && predicate(x));
        if (!text || !separator || (e.limit && !limit)) return;
        return `${text}.split(${e.regex ?? separator}${limit ? ', ' + limit : ''})`;
      }
      case 'iterate': {
        const array = arrayOf(e.name);
        if (
          !array ||
          e.method === 'map' ||
          e.method === 'flatMap' ||
          (!records && (e.waits || e.key)) ||
          hidesRecords(e.body, [e.element, e.position])
        )
          return;
        const item = names.local(e.element, 'item' + depth);
        const index = e.position && names.local(e.position, 'index' + depth);
        const nested = new Map(scope).set(e.element, item);
        if (e.position && index) nested.set(e.position, index);
        const body = print(e.body, nested, depth + 1);
        if (!body) return;
        // A projected witness already contains the field value.
        const field = records && /\[\]\.(\w+)$/.exec(e.name)?.[1];
        const element = field ? `{ ${field}: ${item} }` : item;
        const params = index ? `${element}, ${index}` : element;
        return `${global}Array.prototype.${e.method}.call(${array}, (${params}) => ${body})`;
      }
      case 'slice': {
        const args = [e.from, e.to].flatMap((x) => (x ? [predicate(x)] : []));
        if (args.includes(undefined)) return;
        const array = arrayOf(e.name);
        return array && `${global}Array.prototype.slice.call(${[array, ...args].join(', ')})`;
      }
      case 'math': {
        if (e.spread || errorChecks.includes(e.method)) return;
        const args = e.args.map(predicate);
        if (args.includes(undefined)) return;
        if (isConversion(e.method)) return `${global}${e.method}(${args.join(', ')})`;
        const owner = e.method.startsWith('is') ? 'Number' : 'Math';
        return `${global}${owner}.${e.method}(${args.join(', ')})`;
      }
    }
  }

  return (expr: Expr) => print(expr, new Map());
}
