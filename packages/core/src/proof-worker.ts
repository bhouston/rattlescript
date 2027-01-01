import { solve } from '@verifyscript/ir';
import type { Response, Task } from './proof-workers.js';

process.on('disconnect', () => process.exit());
process.on('message', (task: Task) => {
  check(task).catch((error) => {
    console.error(error);
    process.exit(2);
  });
});

async function check({ functions, settings, trace, unsupported, policy, review }: Task) {
  const result: Exclude<Response, { local: true }> = {
    report: { verified: [], diagnostics: [] },
    queries: [],
    review: review && { changes: review.changes, cases: [], strength: [] },
  };
  const local = new Error('Needs the source program for numeric widening');
  try {
    result.report = await solve(
      functions,
      {
        ...settings,
        onQuery: trace ? (query) => result.queries.push(query) : undefined,
      },
      {
        unsupported,
        policy: policy && ((fn) => policy.get(fn)),
        review: review && {
          ...result.review!,
          staticMethods: review.staticMethods,
          summarize: (fn) => review.summaries.get(fn)!,
        },
        onProgress: (...event) => process.send!({ event }),
        wider: new Map(
          functions.map((fn) => [
            fn,
            () => {
              throw local;
            },
          ]),
        ),
      },
    );
    process.send!(result);
  } catch (error) {
    if (error !== local) throw error;
    process.send!({ local: true });
  }
}
