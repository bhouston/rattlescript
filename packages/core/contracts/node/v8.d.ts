// Byte counts, unless the name says otherwise.
interface HeapInfo {
  readonly total_heap_size: NonNegativeInteger;
  readonly total_heap_size_executable: NonNegativeInteger;
  readonly total_physical_size: NonNegativeInteger;
  readonly total_available_size: NonNegativeInteger;
  readonly used_heap_size: NonNegativeInteger;
  readonly heap_size_limit: NonNegativeInteger;
  readonly malloced_memory: NonNegativeInteger;
  readonly peak_malloced_memory: NonNegativeInteger;
  /** @range 0 1 */
  readonly does_zap_garbage: uint32;
  readonly number_of_native_contexts: NonNegativeInteger;
  readonly number_of_detached_contexts: NonNegativeInteger;
  readonly total_global_handles_size: NonNegativeInteger;
  readonly used_global_handles_size: NonNegativeInteger;
  readonly external_memory: NonNegativeInteger;
}

interface HeapSpaceInfo {
  readonly space_size: NonNegativeInteger;
  readonly space_used_size: NonNegativeInteger;
  readonly space_available_size: NonNegativeInteger;
  readonly physical_space_size: NonNegativeInteger;
  readonly space_name: string;
}
