interface Process {
  /** @range 1 Uint32.MAX_VALUE */
  readonly pid: uint32;
  readonly arch: string;
  readonly argv0: string;
  readonly execPath: string;
  readonly platform: string;
  readonly version: string;
  readonly hrtime: HRTime;

  /** @ensures result >= 0 */
  uptime(): FiniteNumber;

  // 64-bit byte counts that can exceed the safe integer range. Zero means no known limit.
  /** @ensures result >= 0 */
  constrainedMemory(): FiniteNumber;

  /** @ensures result >= 0 */
  availableMemory(): FiniteNumber;
}

// process.hrtime. Nanoseconds from an arbitrary origin. Each call supplies a fresh sample.
interface HRTime {
  /** @ensures result >= 0n */
  bigint(): bigint;
}

interface MemoryUsage {
  readonly rss: NonNegativeInteger;
  readonly heapTotal: NonNegativeInteger;
  readonly heapUsed: NonNegativeInteger;
  readonly external: NonNegativeInteger;
  readonly arrayBuffers: NonNegativeInteger;
}

// The result of process.cpuUsage() without a previous value.
interface CpuUsage {
  readonly user: NonNegativeInteger;
  readonly system: NonNegativeInteger;
}

interface ResourceUsage {
  readonly userCPUTime: NonNegativeInteger;
  readonly systemCPUTime: NonNegativeInteger;
  readonly maxRSS: NonNegativeInteger;
  readonly minorPageFault: NonNegativeInteger;
  readonly majorPageFault: NonNegativeInteger;
  readonly fsRead: NonNegativeInteger;
  readonly fsWrite: NonNegativeInteger;
  readonly voluntaryContextSwitches: NonNegativeInteger;
  readonly involuntaryContextSwitches: NonNegativeInteger;
}
