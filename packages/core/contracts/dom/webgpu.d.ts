// Constants, fields and arguments follow the Web IDL and validation rules in https://gpuweb.github.io/gpuweb/.

// Pass these namespace objects as parameters. Add distinct flags to combine them.
interface GPUBufferUsage {
  /** @range 1 1 */
  readonly MAP_READ: uint32;
  /** @range 2 2 */
  readonly MAP_WRITE: uint32;
  /** @range 4 4 */
  readonly COPY_SRC: uint32;
  /** @range 8 8 */
  readonly COPY_DST: uint32;
  /** @range 16 16 */
  readonly INDEX: uint32;
  /** @range 32 32 */
  readonly VERTEX: uint32;
  /** @range 64 64 */
  readonly UNIFORM: uint32;
  /** @range 128 128 */
  readonly STORAGE: uint32;
  /** @range 256 256 */
  readonly INDIRECT: uint32;
  /** @range 512 512 */
  readonly QUERY_RESOLVE: uint32;
}

interface GPUMapMode {
  /** @range 1 1 */
  readonly READ: uint32;
  /** @range 2 2 */
  readonly WRITE: uint32;
}

interface GPUTextureUsage {
  /** @range 1 1 */
  readonly COPY_SRC: uint32;
  /** @range 2 2 */
  readonly COPY_DST: uint32;
  /** @range 4 4 */
  readonly TEXTURE_BINDING: uint32;
  /** @range 8 8 */
  readonly STORAGE_BINDING: uint32;
  /** @range 16 16 */
  readonly RENDER_ATTACHMENT: uint32;
  /** @range 32 32 */
  readonly TRANSIENT_ATTACHMENT: uint32;
}

interface GPUShaderStage {
  /** @range 1 1 */
  readonly VERTEX: uint32;
  /** @range 2 2 */
  readonly FRAGMENT: uint32;
  /** @range 4 4 */
  readonly COMPUTE: uint32;
}

interface GPUColorWrite {
  /** @range 1 1 */
  readonly RED: uint32;
  /** @range 2 2 */
  readonly GREEN: uint32;
  /** @range 4 4 */
  readonly BLUE: uint32;
  /** @range 8 8 */
  readonly ALPHA: uint32;
  /** @range 15 15 */
  readonly ALL: uint32;
}

// WebGPU 64-bit sizes and source locations must fit in a JavaScript safe integer.
interface GPUBuffer {
  readonly size: NonNegativeInteger;
  readonly usage: uint32;

  /** @requires true */
  unmap(): void;

  /** @requires true */
  destroy(): void;
}

interface GPUTexture {
  readonly width: uint32;
  readonly height: uint32;
  readonly depthOrArrayLayers: uint32;
  readonly mipLevelCount: uint32;
  readonly sampleCount: uint32;
  readonly usage: uint32;

  /** @requires true */
  destroy(): void;
}

interface GPUQuerySet {
  readonly count: uint32;

  /** @requires true */
  destroy(): void;
}

interface GPUCompilationMessage {
  readonly lineNum: NonNegativeInteger;
  readonly linePos: NonNegativeInteger;
  readonly offset: NonNegativeInteger;
  readonly length: NonNegativeInteger;
}

// WGSL subgroup sizes are powers of two from 4 to 128.
interface GPUAdapterInfo {
  /** @range 4 128 */
  readonly subgroupMinSize: uint32;
  /** @range 4 128 */
  readonly subgroupMaxSize: uint32;
}

// Each lower bound is the default that every adapter and device meets, including compatibility mode.
// An alignment limit is a power of two that is at most its default.
interface GPUSupportedLimits {
  /** @range 4096 Uint32.MAX_VALUE */
  readonly maxTextureDimension1D: uint32;
  /** @range 4096 Uint32.MAX_VALUE */
  readonly maxTextureDimension2D: uint32;
  /** @range 2048 Uint32.MAX_VALUE */
  readonly maxTextureDimension3D: uint32;
  /** @range 256 Uint32.MAX_VALUE */
  readonly maxTextureArrayLayers: uint32;
  /** @range 4 Uint32.MAX_VALUE */
  readonly maxBindGroups: uint32;
  /** @range 24 Uint32.MAX_VALUE */
  readonly maxBindGroupsPlusVertexBuffers: uint32;
  /** @range 64 Uint32.MAX_VALUE */
  readonly maxImmediateSize: uint32;
  /** @range 1000 Uint32.MAX_VALUE */
  readonly maxBindingsPerBindGroup: uint32;
  /** @range 8 Uint32.MAX_VALUE */
  readonly maxDynamicUniformBuffersPerPipelineLayout: uint32;
  /** @range 4 Uint32.MAX_VALUE */
  readonly maxDynamicStorageBuffersPerPipelineLayout: uint32;
  /** @range 16 Uint32.MAX_VALUE */
  readonly maxSampledTexturesPerShaderStage: uint32;
  /** @range 16 Uint32.MAX_VALUE */
  readonly maxSamplersPerShaderStage: uint32;
  /** @range 8 Uint32.MAX_VALUE */
  readonly maxStorageBuffersPerShaderStage: uint32;
  readonly maxStorageBuffersInVertexStage: uint32;
  /** @range 4 Uint32.MAX_VALUE */
  readonly maxStorageBuffersInFragmentStage: uint32;
  /** @range 4 Uint32.MAX_VALUE */
  readonly maxStorageTexturesPerShaderStage: uint32;
  readonly maxStorageTexturesInVertexStage: uint32;
  /** @range 4 Uint32.MAX_VALUE */
  readonly maxStorageTexturesInFragmentStage: uint32;
  /** @range 12 Uint32.MAX_VALUE */
  readonly maxUniformBuffersPerShaderStage: uint32;
  /** @range 16384 Number.MAX_SAFE_INTEGER */
  readonly maxUniformBufferBindingSize: NonNegativeInteger;
  /** @range 134217728 Number.MAX_SAFE_INTEGER */
  readonly maxStorageBufferBindingSize: NonNegativeInteger;
  /** @range 32 256 */
  readonly minUniformBufferOffsetAlignment: uint32;
  /** @range 32 256 */
  readonly minStorageBufferOffsetAlignment: uint32;
  /** @range 8 Uint32.MAX_VALUE */
  readonly maxVertexBuffers: uint32;
  /** @range 268435456 Number.MAX_SAFE_INTEGER */
  readonly maxBufferSize: NonNegativeInteger;
  /** @range 16 Uint32.MAX_VALUE */
  readonly maxVertexAttributes: uint32;
  /** @range 2048 Uint32.MAX_VALUE */
  readonly maxVertexBufferArrayStride: uint32;
  /** @range 15 Uint32.MAX_VALUE */
  readonly maxInterStageShaderVariables: uint32;
  /** @range 4 Uint32.MAX_VALUE */
  readonly maxColorAttachments: uint32;
  /** @range 32 Uint32.MAX_VALUE */
  readonly maxColorAttachmentBytesPerSample: uint32;
  /** @range 16384 Uint32.MAX_VALUE */
  readonly maxComputeWorkgroupStorageSize: uint32;
  /** @range 128 Uint32.MAX_VALUE */
  readonly maxComputeInvocationsPerWorkgroup: uint32;
  /** @range 128 Uint32.MAX_VALUE */
  readonly maxComputeWorkgroupSizeX: uint32;
  /** @range 128 Uint32.MAX_VALUE */
  readonly maxComputeWorkgroupSizeY: uint32;
  /** @range 64 Uint32.MAX_VALUE */
  readonly maxComputeWorkgroupSizeZ: uint32;
  /** @range 65535 Uint32.MAX_VALUE */
  readonly maxComputeWorkgroupsPerDimension: uint32;
}

// Use the portable maxComputeWorkgroupsPerDimension limit.
interface GPUComputePassEncoder {
  /**
   * @requires x <= Uint16.MAX_VALUE
   * @requires y === undefined || y <= Uint16.MAX_VALUE
   * @requires z === undefined || z <= Uint16.MAX_VALUE
   */
  dispatchWorkgroups(x: NonNegativeInteger, y?: NonNegativeInteger, z?: NonNegativeInteger): void;

  /** @requires true */
  end(): void;
}

// Attachment, buffer and query set bounds depend on encoder state and are not checked.
// The viewport is also subject to maxTextureDimension2D, which is not checked.
interface GPURenderPassEncoder {
  setScissorRect(x: uint32, y: uint32, width: uint32, height: uint32): void;

  setStencilReference(reference: uint32): void;

  /**
   * @requires -Float32.MAX_VALUE <= x && x <= Float32.MAX_VALUE
   * @requires -Float32.MAX_VALUE <= y && y <= Float32.MAX_VALUE
   * @requires 0 <= width && width <= Float32.MAX_VALUE
   * @requires 0 <= height && height <= Float32.MAX_VALUE
   * @requires 0 <= minDepth && minDepth <= maxDepth && maxDepth <= 1
   */
  setViewport(x: float64, y: float64, width: float64, height: float64, minDepth: float64, maxDepth: float64): void;

  beginOcclusionQuery(queryIndex: uint32): void;

  /** @requires true */
  endOcclusionQuery(): void;

  /** @requires true */
  end(): void;

  draw(vertexCount: uint32, instanceCount?: uint32, firstVertex?: uint32, firstInstance?: uint32): void;

  /**
   * @requires baseVertex === undefined || (Int32.MIN_VALUE <= baseVertex && baseVertex <= Int32.MAX_VALUE)
   */
  drawIndexed(
    indexCount: uint32,
    instanceCount?: uint32,
    firstIndex?: uint32,
    baseVertex?: int,
    firstInstance?: uint32,
  ): void;
}

interface GPURenderBundleEncoder {
  draw(vertexCount: uint32, instanceCount?: uint32, firstVertex?: uint32, firstInstance?: uint32): void;

  /**
   * @requires baseVertex === undefined || (Int32.MIN_VALUE <= baseVertex && baseVertex <= Int32.MAX_VALUE)
   */
  drawIndexed(
    indexCount: uint32,
    instanceCount?: uint32,
    firstIndex?: uint32,
    baseVertex?: int,
    firstInstance?: uint32,
  ): void;
}
