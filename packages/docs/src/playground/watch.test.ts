import { afterEach, expect, test, vi } from 'vitest';
import { watch } from './watch.js';

function start() {
  vi.useFakeTimers();
  const worker = Object.assign(new EventTarget(), { terminate: vi.fn() });
  const receive = vi.fn();
  const fail = vi.fn();
  const stop = watch(worker, receive, fail);
  const send = (type: string) => worker.dispatchEvent(new MessageEvent('message', { data: { type } }));
  return { worker, receive, fail, stop, send };
}

afterEach(() => {
  vi.useRealTimers();
});

test('a stalled check ends and ignores late results', () => {
  const { worker, receive, fail, send } = start();
  vi.advanceTimersByTime(80_000);
  send('ready');
  vi.advanceTimersByTime(89_999);
  expect(fail).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fail).toHaveBeenCalledWith(expect.stringContaining('90 seconds'));
  expect(worker.terminate).toHaveBeenCalledOnce();
  send('report');
  expect(receive).toHaveBeenCalledOnce();
});

test.each(['cancel', 'report', 'error', 'messageerror'])('clears the timer on %s', (reason) => {
  const { worker, stop, send, fail } = start();
  if (reason === 'cancel') stop();
  else if (reason === 'report') send(reason);
  else worker.dispatchEvent(new Event(reason));
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  expect(fail).toHaveBeenCalledTimes(reason.endsWith('error') ? 1 : 0);
});
