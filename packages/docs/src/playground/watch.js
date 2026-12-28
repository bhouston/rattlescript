// A solver worker can stall without sending an error. Allow the solver's
// 60-second query limit plus time for startup and reporting.
export function watch(worker, receive, fail) {
  let stopped = false;
  let timer;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    worker.terminate();
  }
  function failed(message) {
    if (stopped) return;
    stop();
    fail(message);
  }
  function reset() {
    clearTimeout(timer);
    timer = setTimeout(() => failed('The verifier stopped responding for 90 seconds.'), 90_000);
  }
  worker.addEventListener('error', (event) => failed(event.message || 'The verifier could not be loaded.'));
  worker.addEventListener('messageerror', () => failed('The verifier sent an unreadable result.'));
  worker.addEventListener('message', ({ data }) => {
    if (stopped) return;
    if (data.type === 'error') return failed(data.message);
    if (data.type === 'progress' || data.type === 'ready') reset();
    else stop();
    receive(data);
  });
  reset();
  return stop;
}
