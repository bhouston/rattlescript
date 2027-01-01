import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { contractFiles, loadLibraries, type Library } from '../packages/core/src/library.js';
import { compile, verify } from '../packages/core/src/verify.js';
import { webIdl } from './dom-idl.js';
import { dom } from './platforms.js';

const pack = 'dom';
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-dom-pack-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'input.vts');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: dom });
}

const sources = contractFiles(pack)
  .filter((file) => !basename(file).startsWith('webg'))
  .map((file) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true));
const libraries = loadLibraries(sources);
const flag: Domain = { plain: 'boolean', integer: false, min: 0, max: 1, nan: false };
const text: Domain = { ...flag, plain: 'string' };
const fields = [...libraries].flatMap(([type, lib]) =>
  [...lib.fields].map(([name, info]) => ({
    type,
    name,
    id: type + '.' + name,
    nullable: !!info.nullable,
    ...domain(info),
  })),
);
// The scalar and the object fields that code cannot set.
const members = [...libraries].flatMap(([type, lib]) =>
  [...lib.fields.keys(), ...lib.objects.keys()]
    .filter((name) => !lib.fields.get(name)?.state)
    .map((name) => type + '.' + name),
);

interface Domain {
  plain?: 'boolean' | 'string';
  integer: boolean;
  min: number;
  max: number;
  nan: boolean;
}
function domain(info: { sort: string; range?: { min: number; max: number }; refinement?: string }): Domain {
  if (info.sort === 'boolean') return flag;
  if (info.sort === 'string') return text;
  if (info.range) return { integer: true, ...info.range, nan: false };
  if (info.refinement === 'NormalizedFloat') return { integer: false, min: 0, max: 1, nan: false };
  if (info.refinement === 'FiniteNumber')
    return { integer: false, min: -Number.MAX_VALUE, max: Number.MAX_VALUE, nan: false };
  return { integer: false, min: -Infinity, max: Infinity, nan: true };
}

// 64-bit integers are limited to the safe integers, as the README states.
const finite = { integer: false, min: -Number.MAX_VALUE, max: Number.MAX_VALUE, nan: false };
const idlDomains: Record<string, Domain> = {
  short: { integer: true, min: -32768, max: 32767, nan: false },
  'unsigned short': { integer: true, min: 0, max: 65535, nan: false },
  long: { integer: true, min: -2147483648, max: 2147483647, nan: false },
  'unsigned long': { integer: true, min: 0, max: 4294967295, nan: false },
  'long long': { integer: true, min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, nan: false },
  'unsigned long long': { integer: true, min: 0, max: Number.MAX_SAFE_INTEGER, nan: false },
  float: finite,
  double: finite,
  boolean: flag,
  string: text,
  'unrestricted double': { integer: false, min: -Infinity, max: Infinity, nan: true },
};

// Ranges smaller than the Web IDL type, each with the specification text that guarantees it.
const html = 'https://html.spec.whatwg.org/multipage/';
const audio = 'https://webaudio.github.io/web-audio-api/';
const narrower: Record<string, string> = {
  'Event.eventPhase': 'https://dom.spec.whatwg.org/#dom-event-eventphase',
  // -1 without the attribute, otherwise a nonnegative long.
  'HTMLInputElement.maxLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLInputElement.minLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLTextAreaElement.maxLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLTextAreaElement.minLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLInputElement.size': html + 'input.html#attr-input-size',
  'HTMLTextAreaElement.cols': html + 'form-elements.html#attr-textarea-cols',
  'HTMLTextAreaElement.rows': html + 'form-elements.html#attr-textarea-rows',
  'HTMLSelectElement.selectedIndex': html + 'form-elements.html#dom-select-selectedindex',
  'HTMLOptionsCollection.selectedIndex': html + 'common-dom-interfaces.html#dom-htmloptionscollection-selectedindex',
  'HTMLOptionElement.index': html + 'form-elements.html#dom-option-index',
  'HTMLTableRowElement.rowIndex': html + 'tables.html#dom-tr-rowindex',
  'HTMLTableRowElement.sectionRowIndex': html + 'tables.html#dom-tr-sectionrowindex',
  'HTMLTableCellElement.cellIndex': html + 'tables.html#dom-tdth-cellindex',
  'HTMLTableCellElement.colSpan': html + 'tables.html#attr-tdth-colspan',
  'HTMLTableCellElement.rowSpan': html + 'tables.html#attr-tdth-rowspan',
  'HTMLTableColElement.span': html + 'tables.html#attr-col-span',
  'HTMLMediaElement.volume': html + 'media.html#dom-media-volume',
  'HTMLAudioElement.volume': html + 'media.html#dom-media-volume',
  'HTMLMediaElement.readyState': html + 'media.html#dom-media-readystate',
  'HTMLAudioElement.readyState': html + 'media.html#dom-media-readystate',
  'HTMLVideoElement.readyState': html + 'media.html#dom-media-readystate',
  'HTMLMediaElement.networkState': html + 'media.html#dom-media-networkstate',
  'HTMLAudioElement.networkState': html + 'media.html#dom-media-networkstate',
  'HTMLVideoElement.networkState': html + 'media.html#dom-media-networkstate',
  'HTMLTrackElement.readyState': html + 'media.html#dom-track-readystate',
  'MediaError.code': html + 'media.html#dom-mediaerror-code',
  'Navigator.hardwareConcurrency': html + 'workers.html#dom-navigator-hardwareconcurrency',
  'EventSource.readyState': html + 'server-sent-events.html#dom-eventsource-readystate',
  'FileReader.readyState': 'https://w3c.github.io/FileAPI/#dom-filereader-readystate',
  'WebSocket.readyState': 'https://websockets.spec.whatwg.org/#dom-websocket-readystate',
  'XMLHttpRequest.readyState': 'https://xhr.spec.whatwg.org/#dom-xmlhttprequest-readystate',
  'GeolocationPositionError.code': 'https://w3c.github.io/geolocation/#dom-geolocationpositionerror-code',
  'GamepadButton.value': 'https://w3c.github.io/gamepad/ GamepadButton, value attribute',
  'AnalyserNode.fftSize': audio + '#dom-analysernode-fftsize',
  'AnalyserNode.frequencyBinCount': audio + '#dom-analysernode-frequencybincount',
  'AnalyserNode.smoothingTimeConstant': audio + '#dom-analysernode-smoothingtimeconstant',
  'PannerNode.coneOuterGain': audio + '#dom-pannernode-coneoutergain',
};
for (const [type, groups] of Object.entries(webIdl))
  if (groups['unsigned short']?.includes('nodeType'))
    narrower[type + '.nodeType'] = 'https://dom.spec.whatwg.org/#dom-node-nodetype';

test('each field allows every value of its Web IDL type, unless the specification rules some out', () => {
  const checked = new Set<string>();
  const tight: string[] = [];
  for (const [type, groups] of Object.entries(webIdl)) {
    for (const [key, names] of Object.entries(groups)) {
      const nullable = key.endsWith('?');
      const idl = nullable ? key.slice(0, -1) : key;
      for (const name of names.split(' ')) {
        const id = type + '.' + name;
        if (libraries.has(idl)) {
          expect(libraries.get(type)!.objects.get(name), id).toEqual({ type: idl, ...(nullable && { nullable }) });
          checked.add(id);
          continue;
        }
        const field = fields.find((f) => f.id === id);
        expect(field, id).toBeDefined();
        expect(field!.nullable, id).toBe(nullable);
        checked.add(id);
        for (const part of idl.split(' / ')) {
          const value = Number(part.slice(1));
          const wide = part.startsWith('=') ? { integer: true, min: value, max: value, nan: false } : idlDomains[part]!;
          expect(wide, id + ' ' + part).toBeDefined();
          if (part.startsWith('=')) expect(field, id).toMatchObject(wide);
          expect(field!.plain, id).toBe(wide.plain);
          // An integer model of a fractional attribute would be wrong.
          if (!wide.integer) expect(field!.integer, id).toBe(false);
          if (field!.min > wide.min || field!.max < wide.max || (wide.nan && !field!.nan)) tight.push(id);
        }
      }
    }
  }
  expect(members.filter((id) => !checked.has(id))).toEqual([]);
  expect([...new Set(tight)].sort()).toEqual(Object.keys(narrower).sort());
});

test('fields, constants and methods agree with the DOM types of TypeScript', () => {
  // Assigning each constant to its literal type checks its value too.
  const lines: string[] = [];
  let count = 0;
  for (const [type, lib] of libraries) {
    for (const { name, min, max, integer, plain, nullable } of fields.filter((f) => f.type === type)) {
      const result = plain ?? (integer && min === max ? min : 'number');
      lines.push(`export const v${count++} = (x: ${type}): ${result}${nullable ? ' | null' : ''} => x.${name};`);
    }
    for (const [name, target] of lib.objects)
      lines.push(
        `export const v${count++} = (x: ${type}): ${target.type}${target.nullable ? ' | null' : ''} => x.${name};`,
      );
    for (const [name, spec] of lib.external) {
      const args = spec.params.map((p) => argument(p, '1'));
      const result = ['void', 'boolean', 'string'].includes(spec.sort) ? spec.sort : 'number';
      lines.push(`export const v${count++} = (x: ${type}): ${result} => x.${name}(${args.join(', ')});`);
    }
    for (const [name, { get, set }] of lib.accessors) {
      const plain = (sort: string) => (['boolean', 'string'].includes(sort) ? sort : 'number');
      if (get) lines.push(`export const v${count++} = (x: ${type}): ${plain(get.sort)} => x.${name};`);
      // The field is writable, and its type has values of the declared one.
      if (set)
        lines.push(
          `export const v${count++} = (x: ${type}): void => { x.${name} = x.${name}; };`,
          `export const v${count++}: [Extract<${type}['${name}'], ${plain(set.params[0]!.sort)}>] extends [never] ? never : true = true;`,
        );
    }
  }
  const file = join(dir, 'types.ts');
  writeFileSync(file, lines.join('\n'));
  const program = ts.createProgram([file], {
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    types: [],
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  });
  const errors = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  expect(errors).toEqual([]);
  expect(count).toBeGreaterThan(800);
});

function argument({ name, sort }: { name: string; sort: string }, number: string) {
  if (sort === 'boolean') return 'true';
  if (sort === 'string') return name === 'fillRule' ? "'evenodd'" : "'a'";
  return number;
}

// The strongest claim the declared domain supports, and one that is slightly too strong.
function claims({ plain, integer, min, max, nan }: Domain, x: string) {
  if (plain === 'boolean') return [`${x} === true || ${x} === false`, x];
  if (plain) return [`${x}.length >= 0`, `${x}.length > 0`];
  if (nan) return [`${x} === ${x} || !(${x} >= 0)`, `Number.isFinite(${x})`];
  if (integer) return [`${min} <= ${x} && ${x} <= ${max}`, min === max ? `${x} !== ${min}` : `${x} < ${max}`];
  if (max === 1) return [`0 <= ${x} && ${x} <= 1`, `${x} < 1`];
  return [`Number.isFinite(${x})`, `0 <= ${x}`];
}

describe('field domains reach the caller', () => {
  test.each(sources.map((s) => [basename(s.fileName), s] as const).filter(([, s]) => s.statements.length))(
    '%s',
    { timeout: 60_000 },
    async (_, source) => {
      const names = new Set(source.statements.map((s) => (s as ts.InterfaceDeclaration).name.text));
      const accepted: string[] = [];
      const code: string[] = [];
      let rejected = 0;
      for (const type of names) {
        const own = fields.filter((f) => f.type === type);
        // One conjunction covers the true claims of an interface.
        const or = (f: (typeof own)[number], i: number) =>
          (f.nullable ? `x.${f.name} === null || ` : '') + claims(f, 'x.' + f.name)[i];
        const good = own.map((f) => '(' + or(f, 0) + ')').join(' && ');
        if (good) {
          accepted.push('good' + type);
          code.push(`function good${type}(x: ${type}): boolean ensures result; { return ${good}; }`);
        }
        // Any fact about one of the fields would prove these disjunctions.
        const plain = own.filter((f) => f.plain);
        const wrong = own.filter((f) => !f.plain).map((f) => or(f, 1));
        if (plain.length) wrong.push(plain.map((f) => or(f, 1)).join(' || '));
        const nullable = [
          ...own.filter((f) => f.nullable).map((f) => f.name),
          ...[...libraries.get(type)!.objects].flatMap(([name, target]) => (target.nullable ? [name] : [])),
        ];
        for (const op of nullable.length ? ['===', '!=='] : [])
          wrong.push(nullable.map((name) => `x.${name} ${op} null`).join(' || '));
        for (const claim of wrong)
          code.push(`function bad${rejected++}(x: ${type}): boolean ensures result; { return ${claim}; }`);
      }
      const report = await check(code.join('\n'));
      expect(report.verified).toEqual(accepted);
      expect(report.diagnostics.map((d) => d.message)).toEqual(Array(rejected).fill('Postcondition failed'));
    },
  );
});

const nonnegative = new Set(['roundRect.radii', 'arc.radius', 'arcTo.radius', 'ellipse.radiusX', 'ellipse.radiusY']);
// The bundled pack states one rule per method. Each entry here is written out independently.
const preconditions: Record<string, { args: (receiver: string) => string; message: string }[]> = {
  start: [{ args: (x) => `${x}.length`, message: 'TimeRanges.start' }],
  end: [{ args: (x) => `${x}.length`, message: 'TimeRanges.end' }],
};

test('every method can be called, and its argument rules are enforced', { timeout: 60_000 }, async () => {
  const code: string[] = [];
  const accepted: string[] = [];
  const failures: string[] = [];
  for (const [type, lib] of libraries as Map<string, Library>) {
    for (const [method, spec] of lib.external) {
      const id = type + '_' + method;
      const args = spec.params.map((p) => argument(p, p.sort === 'number' ? '0' : '0.5'));
      const guard = preconditions[method] ? 'if (x.length === 0) return 0;' : '';
      accepted.push(id);
      code.push(`function ${id}(x: ${type}): int { ${guard} ${`x.${method}(${args.join(', ')});`} return 1; }`);
      const wrong = spec.params.flatMap((p, i) =>
        nonnegative.has(method + '.' + p.name)
          ? [args.with(i, '-1')]
          : preconditions[method]
            ? [['x.length'], ['-1']]
            : [],
      );
      for (const [i, list] of wrong.entries()) {
        code.push(`function ${id}_${i}(x: ${type}): int { x.${method}(${list.join(', ')}); return 1; }`);
        failures.push('Precondition failed calling ' + type + '.' + method);
      }
    }
  }
  // A result expression cannot be discarded.
  const source = code
    .join('\n')
    .replace(/x\.(has\w*|isPoint\w+|now|start|end|contains|substringData|getProperty\w+)\(/g, 'const r = x.$1(');
  const report = await check(source);
  expect(report.verified).toEqual(accepted);
  expect(report.diagnostics.map((d) => d.message)).toEqual(failures);
});

// Node implements some of these interfaces. mulberry32 with a fixed seed keeps the inputs repeatable.
let seed = 0x5eed;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n: number) => Math.floor(random() * n);
const doubles = [NaN, Infinity, -Infinity, -0, 0, 0.1, Number.MIN_VALUE, Number.MAX_VALUE, -1, 2 ** 53];

const instances: Record<string, (i: number) => object> = {
  AbortSignal: (i) => (i % 2 ? AbortSignal.abort() : new AbortController().signal),
  Event: () => new Event('x', { cancelable: true, bubbles: true }),
  CloseEvent: (i) => new CloseEvent('close', { code: [0, 1, 1000, 4999, 65535][i % 5] }),
  Blob: () => new Blob(['x'.repeat(int(1000))]),
  File: (i) => new File(['x'.repeat(int(1000))], 'f', { lastModified: [0, -1, 1, int(2 ** 40)][i % 4] }),
  URL: (i) => new URL(['https://u:p@a.test:81/b?c#d', 'about:blank', 'file:///x'][i % 3]!),
  URLSearchParams: () => new URLSearchParams(Array.from({ length: int(20) }, (_, i) => ['k' + i, 'v'])),
  Request: (i) => new Request('https://example.org/', { method: i % 2 ? 'POST' : 'GET' }),
  Response: (i) => (i === 0 ? Response.error() : new Response(null, { status: 200 + int(400) })),
  Performance: () => performance,
  PerformanceMark: (i) => performance.mark('m' + i, { startTime: random() * 1e6 }),
  PerformanceMeasure: (i) => performance.measure('x' + i, { start: random() * 1e6, end: random() * 1e6 }),
  PerformanceEntry: (i) => performance.mark('e' + i),
  Navigator: () => navigator,
  CountQueuingStrategy: (i) => new CountQueuingStrategy({ highWaterMark: doubles[i % doubles.length]! }),
  ByteLengthQueuingStrategy: (i) => new ByteLengthQueuingStrategy({ highWaterMark: doubles[i % doubles.length]! }),
  BroadcastChannel: (i) => new BroadcastChannel('verifyscript-' + i),
};

test('contracts hold for the classes that Node implements', () => {
  const checked: string[] = [];
  for (const [type, create] of Object.entries(instances)) {
    // Older Node versions lack CloseEvent.
    if (!(type in globalThis)) continue;
    const lib = libraries.get(type)!;
    for (let i = 0; i < 40; i++) {
      const object = create(i) as Record<string, unknown>;
      for (const field of fields.filter((f) => f.type === type)) {
        // Node leaves this browser-only field out.
        if (field.id === 'Navigator.maxTouchPoints') continue;
        // Node defines the constants on the constructor only.
        const value = (object[field.name] ?? (object.constructor as never)[field.name]) as number;
        checked.push(field.id);
        expect(typeof value, field.id).toBe(field.plain ?? 'number');
        if (field.plain) continue;
        if (field.integer) expect(Number.isSafeInteger(value), field.id).toBe(true);
        if (Number.isNaN(value)) expect(field.nan, field.id).toBe(true);
        else expect(field.min <= value && value <= field.max, field.id + ' ' + value).toBe(true);
      }
      for (const [name, target] of lib.objects) {
        // Node leaves this browser-only field out.
        if (type === 'Navigator') continue;
        checked.push(type + '.' + name);
        expect(object[name], type + '.' + name).toBeInstanceOf(globalThis[target.type as 'URLSearchParams']);
      }
      for (const [method, spec] of lib.external) {
        const before = fields.filter((f) => f.type === type).map((f) => object[f.name]);
        const args = spec.params.map(() => 'k1');
        const result = (object[method] as (...args: string[]) => unknown).apply(object, args);
        checked.push(type + '.' + method);
        if (spec.sort === 'void') expect(result).toBeUndefined();
        else if (spec.sort === 'boolean') expect(typeof result).toBe('boolean');
        else expect(Number.isFinite(result), type + '.' + method).toBe(true);
        // A call must not change a modeled field.
        expect(fields.filter((f) => f.type === type).map((f) => object[f.name])).toEqual(before);
      }
    }
  }
  // Every instance has at least one member to compare.
  expect(new Set(checked.map((id) => id.split('.')[0]))).toEqual(
    new Set(Object.keys(instances).filter((type) => type in globalThis)),
  );
  expect([WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED]).toEqual([0, 1, 2, 3]);
});

test('checks typical handlers, and finds the missing guards', async () => {
  const readme = readFileSync('packages/core/contracts/dom/README.md', 'utf8').replaceAll('\r\n', '\n');
  const example = /```text\n(\/\/ Seconds of media[^]*?)```/.exec(readme)![1]!;
  const report = await check(`${example}
    export function wheelPixels(event: WheelEvent, lineHeight: float64): float64
      ensures event.deltaMode !== event.DOM_DELTA_PIXEL || result === event.deltaY;
    {
      event.preventDefault();
      return event.deltaMode === event.DOM_DELTA_LINE ? event.deltaY * lineHeight : event.deltaY;
    }
    function emptyRange(buffered: TimeRanges): float64 { return buffered.end(buffered.length - 1); }
    function corner(ctx: CanvasRenderingContext2D, r: float64): void { ctx.roundRect(0, 0, 10, 10, r); }
    function noLimit(area: HTMLTextAreaElement): int requires area.textLength <= area.maxLength + 1; ensures result >= 0;
    { return area.maxLength - area.textLength; }
    function twoSamples(p: Performance): boolean ensures result; { const a = p.now(); const b = p.now(); return a === b; }
  `);
  expect(report.verified).toEqual(['bufferedAhead', 'wheelPixels']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling TimeRanges.end',
    'Precondition failed calling CanvasRenderingContext2D.roundRect',
    'Postcondition failed',
    'Postcondition failed',
  ]);
});

// The fields of any object that a method of the pack can change, by type. None of these methods runs script.
const changes: Record<string, [types: RegExp, fields: string]> = {
  preventDefault: [/Event/, 'defaultPrevented returnValue'],
  stopPropagation: [/Event/, 'cancelBubble'],
  stopImmediatePropagation: [/Event/, 'cancelBubble'],
  stop: [/^MediaStreamTrack$/, 'readyState'],
  // The canvas drawing state.
  restore: [
    /CanvasRenderingContext2D/,
    'direction fillStyle filter font fontKerning fontStretch fontVariantCaps globalAlpha globalCompositeOperation ' +
      'imageSmoothingEnabled imageSmoothingQuality letterSpacing lineCap lineDashOffset lineJoin lineWidth miterLimit ' +
      'shadowBlur shadowColor shadowOffsetX shadowOffsetY strokeStyle textAlign textBaseline textRendering wordSpacing',
  ],
};
const unchanging =
  'hasChildNodes cancelAnimationFrame cancelIdleCallback clearInterval clearTimeout clearWatch close disconnect now start end has ' +
  'hasAttribute hasAttributes hasFocus hasPointerCapture contains substringData getPropertyValue getPropertyPriority ' +
  'isPointInPath isPointInStroke arc arcTo beginPath bezierCurveTo clearRect clip closePath ellipse fill fillRect lineTo ' +
  'moveTo quadraticCurveTo rect resetTransform rotate roundRect save scale setTransform stroke strokeRect transform translate';

test('no method in the pack changes a modeled field', () => {
  // A new method belongs in one of the lists above.
  const methods = new Set([...libraries.values()].flatMap((lib) => [...lib.external.keys()]));
  expect([...methods].toSorted()).toEqual([...Object.keys(changes), ...unchanging.split(' ')].toSorted());
  for (const [method, [types, names]] of Object.entries(changes)) {
    const changed = [...libraries.keys()].filter((type) => types.test(type));
    expect(changed, method).not.toEqual([]);
    for (const id of changed.flatMap((type) => names.split(' ').map((name) => type + '.' + name)))
      expect(members, method + ' changes ' + id).not.toContain(id);
  }
});

describe('a field that code can set', () => {
  let id = 0;
  const run = async (claim: string, body: string, type = 'void', rest = '') => {
    const file = join(dir, `set${++id}.ts`);
    writeFileSync(
      file,
      `/** @ensures ${claim} */
export function f(ctx: CanvasRenderingContext2D, other: CanvasRenderingContext2D, n: number): ${type} { ${body} }
${rest}`,
    );
    const { verified, diagnostics } = await verify([file], { compilerOptions: dom });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  test.each([
    ['true', 'ctx.lineWidth = 1;', 'void'],
    ['true', 'ctx.lineWidth = NaN; ctx.lineWidth = -0; ctx.lineWidth = n / 0;', 'void'],
    [
      'true',
      "if (n > 2) ctx.fillStyle = 'red'; else ctx.filter = 'none'; for (let i = 0; i < 3; i++) ctx.lineWidth = i;",
      'void',
    ],
    ['0 <= result && result <= 1', 'ctx.globalAlpha *= 0.5; ctx.globalAlpha = 7; return ctx.globalAlpha;', 'number'],
    ['result', "ctx.font += ' serif'; const font = ctx.font; ctx.font = 'x'; return font === font;", 'boolean'],
    ['result === ctx.canvas.width', 'ctx.lineWidth = 3; return ctx.canvas.width;', 'number'],
    ['result === 1', 'ctx.lineWidth = 1; return ctx.lineWidth;', 'number'],
    ['result === false', 'ctx.imageSmoothingEnabled = false; return ctx.imageSmoothingEnabled;', 'boolean'],
    ["result === 'butt'", "ctx.lineCap = 'butt'; return ctx.lineCap;", 'string'],
    ['result', 'return ctx.lineWidth === ctx.lineWidth || Number.isNaN(ctx.lineWidth);', 'boolean'],
  ])('proves %s after %s', async (claim, body, type) => {
    expect(await run(claim, body, type)).toEqual({ verified: ['f'], messages: [] });
  });
  test.each([
    ['a number that some browsers round', 'result === 0.3', 'ctx.lineWidth = 0.3; return ctx.lineWidth;', 'number'],
    ['a number that is ignored', 'result === 0', 'ctx.lineWidth = 0; return ctx.lineWidth;', 'number'],
    ['a color that was set', "result === 'red'", "ctx.shadowColor = 'red'; return ctx.shadowColor;", 'string'],
    [
      'an old value after a write to another name',
      'result',
      'const old = ctx.lineWidth; other.lineWidth = 2; return old === ctx.lineWidth;',
      'boolean',
    ],
    ['a second read of a color', 'result', 'return ctx.shadowColor === ctx.shadowColor;', 'boolean'],
    ['code after a write', 'result === 4', 'ctx.lineWidth = 3; return n;', 'number'],
  ])('knows nothing about %s', async (_, claim, body, type) => {
    expect(await run(claim, body, type)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });
  test.each([
    [
      "ctx.shadowColor === 'red'",
      "ctx.shadowColor = 'red';",
      'The value of ctx.shadowColor is unknown in a contract, because the object can ignore or change what code writes',
    ],
    ['true', 'ctx.lineWidth++;', 'Write ctx.lineWidth = ... with the new value'],
    ['true', "ctx.fillStyle += 'x';", 'The contract of ctx.fillStyle does not say what a read gives'],
  ])('rejects with %s: %s', async (claim, body, message) => {
    expect(await run(claim, body)).toEqual({ verified: [], messages: [message] });
  });
  test('checks JavaScript, with and without isolated mode', async () => {
    const file = join(dir, 'set.js');
    writeFileSync(
      file,
      `/** @param {CanvasRenderingContext2D} context @returns {void}
 * @ensures true */
export function thin(context) { context.lineWidth = 1; }
/** @param {CanvasRenderingContext2D} context @returns {number}
 * @ensures result === 2 */
export function wrong(context) { context.lineWidth = 1; return context.lineWidth; }`,
    );
    for (const isolated of [false, true]) {
      const { verified, diagnostics } = await verify([file], { compilerOptions: dom, isolated });
      expect(verified).toEqual(['thin']);
      expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
    }
  });
  // `any` keeps each second function out of the subset, so only its writes count.
  test.each([
    ['an assignment', 'o.lineWidth += 1;', ['f']],
    ['a definition', "Object.defineProperty(o, 'lineWidth', { value: 1 });", []],
    ['a deletion', 'delete o.lineWidth;', []],
  ])('%s in code that is not checked', async (_, body, verified) => {
    const report = await run('true', 'ctx.lineWidth = 1;', 'void', `export function g(o: any) { ${body} }`);
    expect(report.verified).toEqual(verified);
    expect(report.messages.includes('lineWidth may be replaced: code that is not checked writes to this name')).toBe(
      !verified.length,
    );
  });
  test.each([
    ['width', 'result >= 0', 'return ctx.canvas.width;', []],
    ['globalAlpha', 'result <= 1', 'return ctx.globalAlpha;', ['f']],
  ])('an assignment to %s in code that is not checked', async (name, claim, body, verified) => {
    expect((await run(claim, body, 'number')).verified).toEqual(['f']);
    const report = await run(claim, body, 'number', `export function g(o: any) { o.${name} = 5; o.x = 1; }`);
    expect(report.verified).toEqual(verified);
    expect(report.messages.includes(`${name} may be replaced: code that is not checked writes to this name`)).toBe(
      !verified.length,
    );
  });
  test('takes a gradient or a pattern as a style', async () => {
    const paint = (type: string, field: string, claim = 'true') =>
      run(
        claim,
        'ctx.lineWidth = 1;',
        'void',
        `/** @ensures ${claim} */
export function paint(ctx: ${type.startsWith('Off') ? 'Offscreen' : ''}CanvasRenderingContext2D, style: ${type.replace('Off ', '')}): void { ctx.${field} = style; }`,
      );
    for (const type of ['CanvasGradient', 'CanvasPattern', 'Off CanvasGradient'])
      for (const field of ['fillStyle', 'strokeStyle'])
        expect(await paint(type, field)).toEqual({ verified: ['f', 'paint'], messages: [] });
    expect((await paint('CanvasGradient', 'fillStyle', 'false')).verified).toEqual([]);
    expect((await paint('CanvasGradient', 'shadowColor')).verified).not.toContain('paint');
    expect((await paint('HTMLElement', 'fillStyle')).verified).not.toContain('paint');
  });
  test('uses the contracts of get and set in a local file', async () => {
    const pack = join(dir, 'heater.d.ts');
    writeFileSync(
      pack,
      `interface Heater {
  readonly limit: float64;
  /** @ensures 0 <= result && result <= 100 */
  get power(): float64;
  /** @requires value >= 0 */
  set power(value: float64);
  get heat(): float64;
}`,
    );
    const file = join(dir, 'heater.ts');
    writeFileSync(
      file,
      `/** @ensures 0 <= result && result <= 200 */
export function good(h: Heater): number { h.power = 5; return h.power + h.power; }
/** @ensures true */
export function negative(h: Heater): void { h.power = -1; }
/** @ensures result === 5 */
export function same(h: Heater): number { h.power = 5; return h.power; }`,
    );
    const { verified, diagnostics } = await verify([file, pack], { compilerOptions: dom });
    expect(verified).toEqual(['good']);
    expect(diagnostics.map((d) => d.message)).toEqual([
      'Precondition failed calling Heater.power',
      'Postcondition failed',
    ]);
  });
});

test.each(['checked', 'classList.length'])('%s read before an await proves nothing after it', async (field) => {
  const body = `{ const before = e.${field}; await null; return before === e.${field}; }`;
  const file = join(dir, 'async.ts');
  writeFileSync(
    file,
    `export async function declared(e: HTMLInputElement): Promise<boolean> ${body}
export const arrow = async (e: HTMLInputElement): Promise<boolean> => ${body};
/** @ensures true */
export async function contract(e: HTMLInputElement): Promise<boolean> ${body}
export function* generator(e: HTMLInputElement): Generator<boolean> ${body.replace('await null', 'yield true')}
/** @ensures result */
export function synchronous(e: HTMLInputElement): boolean ${body.replace(' await null;', '')}`,
  );
  const report = await verify([file], { compilerOptions: dom });
  expect(report.verified).toEqual(['synchronous']);
  expect(report.diagnostics.map((d) => d.line)).toEqual([1, 2, 4, 5]);
  const script = join(dir, 'async.js');
  writeFileSync(
    script,
    `export class Form {
  /** @param {HTMLInputElement} e @returns {Promise<boolean>}
   * @ensures true */
  async method(e) ${body}
}`,
  );
  for (const isolated of [false, true])
    expect((await verify([script], { compilerOptions: dom, isolated })).verified).toEqual([]);
});

test('boolean fields have either value, and those that can change during a call are left out', async () => {
  const report = await check(`
    export function counts(input: HTMLInputElement): int
      ensures (result === 1) === (input.checked && !input.disabled);
    { return input.checked && !input.disabled ? 1 : 0; }
    export function kept(event: KeyboardEvent): boolean
      ensures result === event.ctrlKey;
    { const before = event.ctrlKey; event.preventDefault(); return before && event.ctrlKey; }
    function enabled(input: HTMLInputElement): boolean ensures result; { return !input.disabled; }
    function same(a: HTMLInputElement, b: HTMLInputElement): boolean ensures result; { return a.checked === b.checked; }
    function distinct(a: HTMLInputElement, b: HTMLInputElement): boolean ensures result; { return a.checked !== b.checked; }
    function stale(event: Event): boolean ensures result;
    { const before = event.defaultPrevented; event.preventDefault(); return before === event.defaultPrevented; }
    function smooth(ctx: CanvasRenderingContext2D): boolean ensures result;
    { const before = ctx.imageSmoothingEnabled; ctx.restore(); return before === ctx.imageSmoothingEnabled; }
  `);
  expect(report.verified).toEqual(['counts', 'kept']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(5).fill('Postcondition failed'));
  // Neither the Web IDL type nor the specification makes these stable booleans.
  const omitted = [
    ['HTMLElement', 'hidden'],
    ['HTMLImageElement', 'complete'],
    ['Event', 'cancelBubble'],
    ['Event', 'returnValue'],
    ['Navigator', 'onLine'],
    ['Window', 'closed'],
  ];
  for (const [type, field] of omitted) expect(libraries.get(type!)!.fields.has(field!), field).toBe(false);
});

test('string fields and methods', async () => {
  const report = await check(`
    export function heading(doc: Document, fallback: string): string
      ensures doc.title === "" || result === doc.title;
      ensures doc.title !== "" || result === fallback;
    { return doc.title === "" ? fallback : doc.title; }
    export function isPng(file: File): boolean
      ensures !result || file.name.length >= 4;
    { return file.type === "image/png" && file.name.endsWith(".png"); }
    export function preview(node: Text): string
      ensures result.length <= 10;
    { return node.substringData(0, 10); }
    export function rest(node: Text, offset: int): string
      requires 0 <= offset && offset <= node.length;
      ensures result.length === node.length - offset;
    { return node.substringData(offset, node.length); }
    export function priority(style: CSSStyleDeclaration, name: string): boolean
      ensures result;
    { const p = style.getPropertyPriority(name); return p === "" || p === "important"; }
    function beyond(node: Text): string { return node.substringData(node.length + 1, 1); }
    function named(doc: Document): string ensures result.length > 0; { return doc.title; }
    function sameTitle(a: Document, b: Document): boolean ensures result; { return a.title === b.title; }
    function otherTitle(a: Document, b: Document): boolean ensures result; { return a.title !== b.title; }
    function twoReads(style: CSSStyleDeclaration): boolean ensures result;
    { const a = style.getPropertyValue("color"); const b = style.getPropertyValue("color"); return a === b; }
    function loaded(request: XMLHttpRequest): string { return request.responseText; }
    function session(doc: Document): string { return doc.cookie; }
  `);

  // No contract describes the last two fields, so only their type is known, and the read can throw.
  expect(report.verified).toEqual(['heading', 'isPng', 'preview', 'rest', 'priority', 'loaded', 'session']);
  expect(report.mayThrow).toEqual(['loaded', 'session']);
  expect(report.diagnostics.map((d) => d.message).toSorted()).toEqual([
    ...Array(4).fill('Postcondition failed'),
    'Precondition failed calling Text.substringData',
  ]);
});

test('unused string fields stay out of a proof, so it can still have a certificate', async () => {
  const file = join(dir, 'certificate.vts');
  writeFileSync(file, 'function wide(c: HTMLCanvasElement): int ensures result >= 0; { return c.width; }');
  const options = { compilerOptions: dom, numericMode: 'safe-integer', requireCertificates: true } as const;
  expect(await verify([file], options)).toEqual({ verified: ['wide'], diagnostics: [] });
});

test('the textarea example runs on structural inputs', async () => {
  const report = await compile(['examples/platform/textarea.vts'], { compilerOptions: dom });
  expect(report.diagnostics).toEqual([]);
  const { charactersLeft } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0]!.javascript)
  );
  const cases = [
    [-1, 5, -1],
    [10, 4, 6],
    [10, 10, 0],
    [10, 12, 0],
  ];
  for (const [maxLength, textLength, left] of cases) expect(charactersLeft({ maxLength, textLength })).toBe(left);
});

test('nested objects have independent inputs, and a const can name one', async () => {
  const report = await check(`
    export function kids(n: HTMLElement): int
      ensures result === n.childNodes.length;
    { const nodes = n.childNodes; return nodes.length; }
    export function filtered(url: URL): boolean
      ensures !result || url.searchParams.size > 0;
    { return url.searchParams.has("q") && url.searchParams.size > 0; }
    export function secure(w: Window): boolean
      ensures !result || w.location.protocol === "https:";
    { return w.location.protocol === "https:" && w.document.title !== ""; }
    export function located(position: GeolocationPosition): float64
      ensures Number.isFinite(result);
    { return position.coords.latitude; }
    export function cancel(event: PointerEvent, box: HTMLElement): int
      ensures result === box.style.length;
    { const before = box.style.length; event.preventDefault(); return before; }
    function sameClass(a: HTMLElement, b: HTMLElement): boolean ensures result;
    { return a.classList.length === b.classList.length; }
    function otherClass(a: HTMLElement, b: HTMLElement): boolean ensures result;
    { return a.classList.length !== b.classList.length; }
    function ownText(n: HTMLElement): boolean ensures result; { return n.children.length !== n.childNodes.length; }
    function fits(n: HTMLElement): boolean ensures result; { return n.children.length <= n.childNodes.length; }
    function whole(n: HTMLElement): boolean { return n.childNodes === n.childNodes; }
    function moving(n: HTMLElement): int { let c = n.children; return c.length; }
    function buffered(m: HTMLMediaElement): int { return m.buffered.length; }
    function maybe(n: HTMLElement): int { return n.childNodes?.length; }
    function chain(w: Window): int { return w.screen?.orientation.angle; }
    function erased(n: HTMLElement): int { ghost const nodes = n.childNodes; return nodes.length; }
  `);
  expect(report.verified).toEqual(['kids', 'filtered', 'secure', 'located', 'cancel']);
  expect(report.diagnostics.map((d) => d.message).toSorted()).toEqual([
    'Expected a declared library field',
    ...Array(2).fill('Optional chaining is unsupported. Compare the value with null or undefined first'),
    ...Array(4).fill('Postcondition failed'),
    ...Array(3).fill('Whole library objects cannot be used as values'),
  ]);
});

test('reads through a const that names a nested object run unchanged', async () => {
  const file = join(dir, 'nested.vts');
  writeFileSync(
    file,
    `export function host(w: Window): string
      ensures result === w.location.host;
    { const place = w.location; const same = place; return same.host; }`,
  );
  const { outputs, diagnostics } = await compile([file], { compilerOptions: dom });
  expect(diagnostics).toEqual([]);
  const { host } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(host({ location: { host: 'a.test' } })).toBe('a.test');
});

test('names of nested objects follow TypeScript scoping', async () => {
  const report = await check(`
    export function shadowed(n: HTMLElement): int
      ensures result === n.childNodes.length + 1;
      requires n.childNodes.length < 100;
    { const nodes = n.childNodes; { const nodes = 1; return nodes + n.childNodes.length; } }
    export function restored(n: HTMLElement): int
      ensures result === n.childNodes.length;
    { const nodes = n.childNodes; if (nodes.length > 5) { const nodes = 7; assert(nodes === 7); } return nodes.length; }
    export function hides(n: HTMLElement): int
      ensures result === n.childNodes.length;
    { const nodes = 1; if (nodes === 1) { const nodes = n.childNodes; return nodes.length; } return n.childNodes.length; }
    export function rebound(n: HTMLElement): int
      ensures result === n.children.length;
    { const nodes = n.childNodes; if (nodes.length >= 0) { const nodes = n.children; return nodes.length; } return n.children.length; }
    export function parameter(n: HTMLElement): int
      ensures result === n.classList.length;
    { if (n.isConnected || !n.isConnected) { const list = n.classList; { const n = list; return n.length; } } return n.classList.length; }
    export function callback(xs: readonly int[], n: HTMLElement): boolean
      requires n.childNodes.length > 0;
      ensures !result || xs.every((x) => x > 0);
    { const nodes = n.childNodes; return nodes.length > 0 && xs.every((nodes) => nodes > 0); }
    function confused(xs: readonly int[], n: HTMLElement): boolean
      ensures !result || xs.every((x) => x === n.childNodes.length);
    { const nodes = n.childNodes; return xs.every((nodes) => nodes === nodes); }
    function stale(n: HTMLElement): int ensures result === n.childNodes.length;
    { const nodes = n.childNodes; { const nodes = n.children; return nodes.length; } }
  `);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(report.verified).toEqual(['shadowed', 'restored', 'hides', 'rebound', 'parameter', 'callback']);
});

test('one parameter name has a type of its own in each file', async () => {
  const [first, second] = ['first.vts', 'second.vts'].map((name) => join(dir, name)) as [string, string];
  const source = (type: string, path: string) =>
    `export function size(x: ${type}): int ensures result === x.${path}.length; { const y = x.${path}; return y.length; }
     function wrong(x: ${type}): int ensures result > 0; { return x.${path}.length; }`;
  writeFileSync(first, source('HTMLElement', 'classList'));
  writeFileSync(second, source('HTMLSelectElement', 'options'));
  const report = await verify([first, second], { compilerOptions: dom });
  expect(report.verified).toHaveLength(2);
  expect(report.diagnostics.map((d) => [d.file, d.message])).toEqual(
    [first, second].map((file) => [file, 'Postcondition failed']),
  );
});

test('a Node parameter has the fields of any node', async () => {
  const report = await check(`
    export function kids(n: Node): int
      ensures result === n.childNodes.length;
    { return n.childNodes.length; }
    export function depth(n: Node): int
      ensures 0 <= result && result <= 2;
      ensures (result === 0) === (n.parentNode === null);
    { const parent = n.parentNode; if (parent === null) return 0; return parent.parentNode === null ? 1 : 2; }
    export function text(n: Node): string
      ensures n.nodeType !== 3 || result === (n.nodeValue ?? "");
    { return n.nodeType === n.TEXT_NODE ? n.nodeValue ?? "" : ""; }
    export function start(range: Range): boolean
      ensures !result || range.startContainer.nodeType === 1;
    { return range.startContainer.nodeType === range.startContainer.ELEMENT_NODE; }
    export function siblings(e: HTMLElement): int
    { const next = e.nextSibling; return next === null ? 0 : next.childNodes.length; }
    function orphan(n: Node): int { return n.parentNode!.childNodes.length; }
    function empty(n: Node): boolean ensures result === (n.childNodes.length > 0); { return n.hasChildNodes(); }
    function first(n: Node): boolean ensures result; { return (n.firstChild === null) === (n.childNodes.length === 0); }
    function same(a: Node, b: Node): boolean ensures result; { return a.nodeType === b.nodeType; }
    function other(a: Node, b: Node): boolean ensures result; { return a.childNodes.length !== b.childNodes.length; }
    function known(n: Node): boolean ensures result; { return n.nodeType === 1; }
  `);
  expect(report.verified).toEqual(['kids', 'depth', 'text', 'start', 'siblings']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'n.parentNode can be null',
    ...Array(5).fill('Postcondition failed'),
  ]);
});

test("a user's own Node keeps its meaning", async () => {
  // The DOM type would prove the first claim and has no field named size.
  const claims = `
/** @ensures result >= 1 */
export function kind(n: Node): number { return n.nodeType; }
/** @ensures Object.is(result, n.size) */
export function size(n: Node): number { return n.size; }`;
  const type = 'interface Node { readonly nodeType: number; readonly size: number }';
  const own = 'class Node { readonly nodeType: number = 0; readonly size: number = 0; }';
  const properties = 'class Node { constructor(readonly nodeType: number, readonly size: number) {} }';
  const file = join(dir, 'own.ts');
  const lib = join(dir, 'node.ts');
  const run = async (declaration: string, exported = '') => {
    writeFileSync(file, declaration + claims);
    writeFileSync(lib, 'export ' + exported);
    return verify(exported ? [file, lib] : [file], { compilerOptions: dom });
  };
  for (const report of [
    await run(type),
    await run("import type { Node } from './node.js';", type),
    await run(own),
    await run("import { Node } from './node.js';", own),
  ]) {
    expect(report.verified).toEqual(['size']);
    expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  }
  for (const report of [await run(properties), await run("import { Node } from './node.js';", properties)]) {
    expect(report.verified).toEqual([]);
    // Both functions fail at the same field, which is reported once.
    expect(report.diagnostics.map((d) => d.message)).toContainEqual(
      expect.stringContaining('nodeType is a parameter property'),
    );
  }
  const script = join(dir, 'own.js');
  writeFileSync(
    script,
    `export class Node {
  /** @param {number} nodeType @param {number} size */
  constructor(nodeType, size) { this.nodeType = nodeType; this.size = size; }
  /** @param {Node} n @returns {number}
   * @ensures result >= 1 */
  kind(n) { return n.nodeType; }
  /** @param {Node} n @returns {number}
   * @ensures Object.is(result, n.size) */
  length(n) { return n.size; }
}`,
  );
  const report = await verify([script], { compilerOptions: dom });
  expect(report.verified).toEqual(['Node.length']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

describe('a field of a global object', () => {
  let id = 0;
  const present = "typeof navigator !== 'undefined'";
  const run = async (claim: string, body: string, type = 'number', options = dom) => {
    const file = join(dir, `global${++id}.ts`);
    writeFileSync(file, `/** @ensures ${claim} */\nexport function f(): ${type} { ${body} }`);
    const { verified, diagnostics } = await verify([file], { compilerOptions: options });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  test.each([
    [
      '1 <= result && result <= 8',
      `const cores = ${present} ? navigator.hardwareConcurrency : 4; return Math.min(Math.max(1, cores), 8);`,
      'number',
    ],
    ['Number.isInteger(result)', `if (!(${present})) return 1; return navigator.hardwareConcurrency;`, 'number'],
    ['result', `if (${present}) { const n = navigator.hardwareConcurrency; return n === n; } return true;`, 'boolean'],
    ['result === "" || result.length > 0', `return ${present} ? navigator.userAgent : '';`, 'string'],
    ['result === true || result === false', `return ${present} ? navigator.onLine : true;`, 'boolean'],
    ['result >= 0', "return typeof document !== 'undefined' ? document.children.length : 0;", 'number'],
    ['result === true || result === false', `return ${present} ? navigator.pdfViewerEnabled : true;`, 'boolean'],
    ['result === null || result.length >= 0', `return ${present} ? navigator.doNotTrack : null;`, 'string | null'],
  ])('proves %s', async (claim, body, type) => {
    expect(await run(claim, body, type)).toEqual({ verified: ['f'], messages: [] });
  });
  test.each([
    ['the global is absent', 'result >= 1', `return ${present} ? navigator.hardwareConcurrency : 0;`, 'number'],
    ['the global exists', 'result === 4', `return ${present} ? navigator.hardwareConcurrency : 4;`, 'number'],
    ['the string is empty', 'result !== ""', `return ${present} ? navigator.userAgent : 'x';`, 'string'],
    ['the page is offline', 'result', `return ${present} ? navigator.onLine : true;`, 'boolean'],
    [
      'the connection changes',
      'result',
      `return ${present} ? navigator.onLine === navigator.onLine : true;`,
      'boolean',
    ],
    [
      'the document is empty',
      'result > 0',
      "return typeof document !== 'undefined' ? document.children.length : 1;",
      'number',
    ],
    [
      'a field without a contract is false',
      'result',
      `return ${present} ? navigator.pdfViewerEnabled : true;`,
      'boolean',
    ],
    ['the field is null', 'result !== null', `return ${present} ? navigator.doNotTrack : 'a';`, 'string | null'],
    [
      'two reads differ',
      'result',
      `return ${present} ? navigator.hardwareConcurrency === navigator.hardwareConcurrency : true;`,
      'boolean',
    ],
  ])('finds the case where %s', async (_, claim, body, type) => {
    expect(await run(claim, body, type)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });
  const absent = (name: string) => `${name} does not exist everywhere. Test typeof ${name} !== 'undefined' first`;
  const unknown = (name: string, field: string) =>
    `${name} is a global object, and no contract describes ${field}. Pass the value as a parameter`;
  test.each([
    ['true', 'return navigator.hardwareConcurrency;', absent('navigator')],
    ['true', "return typeof document !== 'undefined' ? navigator.hardwareConcurrency : 4;", absent('navigator')],
    ['true', 'return document.children.length;', absent('document')],
    [
      'true',
      "return typeof document !== 'undefined' ? document.body.clientWidth : 0;",
      'document.body can be null. Pass the object as a parameter',
    ],
    ['true', `return ${present} ? navigator.languages.length : 0;`, unknown('navigator', 'navigator.languages.length')],
    [
      'true',
      "return typeof localStorage !== 'undefined' ? localStorage.length : 0;",
      unknown('localStorage', 'localStorage.length'),
    ],
    [
      'result === navigator.hardwareConcurrency',
      'return 4;',
      'The value of navigator.hardwareConcurrency can change, so only executable code can read it. Read it into a const',
    ],
  ])('rejects with %s: %s', async (claim, body, message) => {
    expect(await run(claim, body)).toEqual({ verified: [], messages: [message] });
  });
  test('reads the same fields in isolated mode', async () => {
    const body = `const cores = ${present} ? navigator.hardwareConcurrency : 4; return Math.min(Math.max(1, cores), 8);`;
    const js = (claim: string, code: string, name = 'f') =>
      `/** @returns {number}\n * @ensures ${claim} */\nexport function ${name}() { ${code} }\n`;
    const isolated = async (...texts: string[]) => {
      const files = texts.map((source, i) => join(dir, `isolated${++id}-${i}.js`));
      texts.forEach((source, i) => writeFileSync(files[i]!, source));
      const { verified, diagnostics } = await verify(files, { compilerOptions: dom, isolated: true });
      return { verified, messages: diagnostics.map((d) => d.message) };
    };
    expect(await isolated(js('1 <= result && result <= 8', body))).toEqual({ verified: ['f'], messages: [] });
    expect(await isolated(js('1 <= result && result <= 7', body))).toEqual({
      verified: [],
      messages: ['Postcondition failed'],
    });
    expect(await isolated(js('true', 'return navigator.hardwareConcurrency;'))).toEqual({
      verified: [],
      messages: [absent('navigator')],
    });
    // The value of the file, not that of the page.
    const own = 'const navigator = make();\nfunction make() { return { hardwareConcurrency: -5 }; }\n';
    expect((await isolated(own + js('result >= 0', body))).verified).toEqual([]);
    // One file with a name of its own does not hide the global from another one.
    const other = 'const screen = 5;\n' + js('result === 5', 'return screen;', 'g');
    expect(await isolated(other, js('1 <= result && result <= 8', body))).toEqual({
      verified: ['g', 'f'],
      messages: [],
    });
  });
  test('names a global without a loaded contract', async () => {
    const { messages } = await run('true', `return ${present} ? navigator.hardwareConcurrency : 4;`, 'number', {
      lib: ['lib.es2022.d.ts'],
      types: ['node'],
    });
    expect(messages).toEqual([unknown('navigator', 'navigator.hardwareConcurrency')]);
  });
});
