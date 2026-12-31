import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { Expr, Fn, Stmt } from '@verifyscript/ir';
import { implementationFile } from './extensions.js';
import { analyze } from './pipeline.js';

const identifier = /^[A-Za-z_][A-Za-z_0-9]*$/;

// Give literals an explicit type even in constant subexpressions. Otherwise Lean can
// infer Nat and truncate a subtraction at zero. Prefix parameters to avoid keywords.
function render(fn: Fn, witness: readonly bigint[]) {
  const inputs = new Map(fn.params.map(({ name }, i) => [name, witness[i]!]));
  const args = fn.params.map(({ name }) => '_arg_' + name).join(' ');

  // Carry a concrete value alongside the translation to reject bad entry witnesses
  // before writing the file. Lean checks the same witness independently with decide.
  function term(e: Expr, result?: string): { text: string; value: bigint | boolean } {
    const child = (x: Expr) => term(x, result);
    if (e.kind === 'literal') {
      if (typeof e.value === 'bigint') return { text: `(${e.value} : Int)`, value: e.value };
      if (typeof e.value === 'boolean') return { text: e.value ? 'True' : 'False', value: e.value };
    }
    if (e.kind === 'var') {
      if (e.name === result) return { text: '_result', value: 0n };
      if (inputs.has(e.name)) return { text: '_arg_' + e.name, value: inputs.get(e.name)! };
    }
    if (e.kind === 'unary') {
      const a = child(e.operand);
      if (e.op === '-' && typeof a.value === 'bigint') return { text: `(-${a.text})`, value: -a.value };
      if (e.op === '!' && typeof a.value === 'boolean') return { text: `(¬ ${a.text})`, value: !a.value };
    }
    if (e.kind === 'binary') {
      const left = child(e.left),
        right = child(e.right);
      const a = left.value,
        b = right.value;
      const pair = (op: string, value: bigint | boolean) => ({ text: `(${left.text} ${op} ${right.text})`, value });
      if (typeof a === 'bigint' && typeof b === 'bigint') {
        switch (e.op) {
          case '+':
            return pair('+', a + b);
          case '-':
            return pair('-', a - b);
          case '===':
            return pair('=', a === b);
          case '!==':
            return pair('≠', a !== b);
          case '>=':
            return pair('≥', a >= b);
          case '<=':
            return pair('≤', a <= b);
          case '>':
            return pair('>', a > b);
          case '<':
            return pair('<', a < b);
        }
      }
      if (typeof a === 'boolean' && typeof b === 'boolean') {
        if (e.op === '&&') return pair('∧', a && b);
        if (e.op === '||') return pair('∨', a || b);
      }
    }
    if (e.kind === 'conditional') {
      const test = child(e.test),
        yes = child(e.yes),
        no = child(e.else);
      if (typeof test.value === 'boolean' && typeof yes.value === typeof no.value)
        return { text: `(if ${test.text} then ${yes.text} else ${no.text})`, value: test.value ? yes.value : no.value };
    }
    throw new Error(`Unsupported Lean expression at ${e.loc.line}:${e.loc.column} (${'op' in e ? e.op : e.kind})`);
  }

  function body(statements: Stmt[]): string {
    const first = statements.at(0);
    const rest = statements.slice(1);
    if (first?.kind === 'return' && !rest.length) return term(first.expr).text;
    if (first?.kind === 'if' && (!rest.length || !first.else.length)) {
      const test = term(first.test);
      if (typeof test.value === 'boolean')
        return `(if ${test.text} then ${body(first.yes)} else ${body(first.else.length ? first.else : rest)})`;
    }
    throw new Error('Lean export supports only return statements and if branches that return');
  }

  const definition = body(fn.body);
  const requires = fn.requires.map((e) => term(e));
  if (requires.some(({ value }) => value !== true))
    throw new Error('Supply a --witness that satisfies every precondition');
  const pre = requires.map(({ text }) => text).join(' ∧ ') || 'True';
  const post = fn.ensures.map(({ expr, result }) => term(expr, result).text).join(' ∧\n    ');
  const contract = `theorem contract_${fn.name} (${args} : Int) (_pre : ${pre}) :
    let _result := model_${fn.name} ${args}
    ${post}`;
  return {
    contract,
    lean: `import Std

def model_${fn.name} (${args} : Int) : Int :=
  ${definition}

example : ∃ ${args} : Int, ${pre} := by
  exact ⟨${witness.join(', ')}, by decide⟩

${contract} := by
  dsimp only [model_${fn.name}] <;> omega
`,
  };
}

async function hash(text: string) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
}

/** Verify one exported bigint function and generate a standalone proof script for Lean to check. */
export async function generateLeanProof(
  file: string,
  witness?: readonly bigint[],
): Promise<{
  /** Name of the exported JavaScript or TypeScript function. */
  name: string;
  /** Standalone Lean source containing the definition, entry witness and theorem. */
  lean: string;
  /** Hexadecimal SHA-256 digest of the input source, including its contract. */
  sourceHash: string;
  /** Hexadecimal SHA-256 digest of the Lean theorem statement before its proof. */
  contractHash: string;
}> {
  const source = readFileSync(file, 'utf8');
  const { statements } = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const [decl] = statements;
  if (
    !implementationFile(file) ||
    statements.length !== 1 ||
    !ts.isFunctionDeclaration(decl) ||
    !decl.name ||
    !identifier.test(decl.name.text) ||
    decl.modifiers?.length !== 1 ||
    decl.modifiers[0]!.kind !== ts.SyntaxKind.ExportKeyword ||
    decl.asteriskToken ||
    !decl.parameters.length ||
    decl.parameters.some(
      (p) =>
        !ts.isIdentifier(p.name) ||
        !identifier.test(p.name.text) ||
        p.initializer ||
        p.dotDotDotToken ||
        p.questionToken,
    )
  )
    throw new Error('Lean export requires one named exported function with simple parameters in a JS or TS file');

  const verifiedFunctions: Fn[] = [];
  const report = await analyze(
    [file],
    false,
    { approvedContracts: [], requirePostconditions: true },
    { source, verifiedFunctions },
  );
  if (report.diagnostics.length) throw new Error(report.diagnostics.map((d) => d.message).join('\n'));
  const [fn] = verifiedFunctions;
  if (
    verifiedFunctions.length !== 1 ||
    fn.name !== decl.name.text ||
    !fn.ensures.length ||
    report.trusted ||
    report.warnings ||
    fn.sort !== 'bigint' ||
    fn.params.length !== decl.parameters.length ||
    fn.params.some((p, i) => p.sort !== 'bigint' || p.name !== decl.parameters[i]!.name.getText())
  )
    throw new Error('Lean export requires a verified bigint function with bigint parameters and postconditions');
  const values = witness ?? fn.params.map(() => 0n);
  if (values.length !== fn.params.length || values.some((v) => typeof v !== 'bigint'))
    throw new Error('Provide one bigint witness per parameter');
  const { contract, lean } = render(fn, values);
  return { name: fn.name, lean, sourceHash: await hash(source), contractHash: await hash(contract) };
}
