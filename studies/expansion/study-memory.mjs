import { getHeapStatistics } from 'node:v8';

const mib = (bytes) => Math.round(bytes / 1024 / 1024);
process.on('exit', () => {
  const { heap_size_limit, used_heap_size } = getHeapStatistics();
  console.error(
    'Study memory in MiB, final heap %d, heap limit %d, peak RSS %d',
    mib(used_heap_size),
    mib(heap_size_limit),
    Math.round(process.resourceUsage().maxRSS / 1024),
  );
});

// Report the locations of internal failures even when the CLI handles the exception.
const previous = Error.prepareStackTrace;
Error.prepareStackTrace = (error, frames) => {
  if (error instanceof TypeError && error.message.includes("reading 'kind'"))
    console.error(frames.map((frame) => frame.toString()).join('\n'));
  return previous(error, frames);
};
