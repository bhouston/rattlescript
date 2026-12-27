// Constants follow the Khronos WebGL 1.0 and 2.0 Web IDL. Argument rules follow the WebGL 1.0 and 2.0
// specifications and the OpenGL ES 2.0.25 and 3.0.6 specifications they build on.
// Preconditions cover errors that the scalar arguments decide without any extension enabled.
// Bindings, device limits, framebuffer contents and extension enumerants are not checked.
// drawingBufferStorage is left out because it changes the drawingBuffer fields.
interface WebGLRenderingContext {
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferWidth: uint32;
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferHeight: uint32;
  readonly drawingBufferFormat: uint32;

  /** @range 0 0 */
  readonly ZERO: uint32;
  /** @range 1 1 */
  readonly ONE: uint32;
  /** @range 0 0 */
  readonly POINTS: uint32;
  /** @range 1 1 */
  readonly LINES: uint32;
  /** @range 2 2 */
  readonly LINE_LOOP: uint32;
  /** @range 3 3 */
  readonly LINE_STRIP: uint32;
  /** @range 4 4 */
  readonly TRIANGLES: uint32;
  /** @range 5 5 */
  readonly TRIANGLE_STRIP: uint32;
  /** @range 6 6 */
  readonly TRIANGLE_FAN: uint32;
  /** @range 512 512 */
  readonly NEVER: uint32;
  /** @range 513 513 */
  readonly LESS: uint32;
  /** @range 514 514 */
  readonly EQUAL: uint32;
  /** @range 515 515 */
  readonly LEQUAL: uint32;
  /** @range 516 516 */
  readonly GREATER: uint32;
  /** @range 517 517 */
  readonly NOTEQUAL: uint32;
  /** @range 518 518 */
  readonly GEQUAL: uint32;
  /** @range 519 519 */
  readonly ALWAYS: uint32;
  /** @range 768 768 */
  readonly SRC_COLOR: uint32;
  /** @range 769 769 */
  readonly ONE_MINUS_SRC_COLOR: uint32;
  /** @range 770 770 */
  readonly SRC_ALPHA: uint32;
  /** @range 771 771 */
  readonly ONE_MINUS_SRC_ALPHA: uint32;
  /** @range 772 772 */
  readonly DST_ALPHA: uint32;
  /** @range 773 773 */
  readonly ONE_MINUS_DST_ALPHA: uint32;
  /** @range 774 774 */
  readonly DST_COLOR: uint32;
  /** @range 775 775 */
  readonly ONE_MINUS_DST_COLOR: uint32;
  /** @range 776 776 */
  readonly SRC_ALPHA_SATURATE: uint32;
  /** @range 32769 32769 */
  readonly CONSTANT_COLOR: uint32;
  /** @range 32770 32770 */
  readonly ONE_MINUS_CONSTANT_COLOR: uint32;
  /** @range 32771 32771 */
  readonly CONSTANT_ALPHA: uint32;
  /** @range 32772 32772 */
  readonly ONE_MINUS_CONSTANT_ALPHA: uint32;
  /** @range 32774 32774 */
  readonly FUNC_ADD: uint32;
  /** @range 32778 32778 */
  readonly FUNC_SUBTRACT: uint32;
  /** @range 32779 32779 */
  readonly FUNC_REVERSE_SUBTRACT: uint32;
  /** @range 7680 7680 */
  readonly KEEP: uint32;
  /** @range 7681 7681 */
  readonly REPLACE: uint32;
  /** @range 7682 7682 */
  readonly INCR: uint32;
  /** @range 7683 7683 */
  readonly DECR: uint32;
  /** @range 5386 5386 */
  readonly INVERT: uint32;
  /** @range 34055 34055 */
  readonly INCR_WRAP: uint32;
  /** @range 34056 34056 */
  readonly DECR_WRAP: uint32;
  /** @range 1028 1028 */
  readonly FRONT: uint32;
  /** @range 1029 1029 */
  readonly BACK: uint32;
  /** @range 1032 1032 */
  readonly FRONT_AND_BACK: uint32;
  /** @range 2304 2304 */
  readonly CW: uint32;
  /** @range 2305 2305 */
  readonly CCW: uint32;
  /** @range 2884 2884 */
  readonly CULL_FACE: uint32;
  /** @range 3042 3042 */
  readonly BLEND: uint32;
  /** @range 3024 3024 */
  readonly DITHER: uint32;
  /** @range 2960 2960 */
  readonly STENCIL_TEST: uint32;
  /** @range 2929 2929 */
  readonly DEPTH_TEST: uint32;
  /** @range 3089 3089 */
  readonly SCISSOR_TEST: uint32;
  /** @range 32823 32823 */
  readonly POLYGON_OFFSET_FILL: uint32;
  /** @range 32926 32926 */
  readonly SAMPLE_ALPHA_TO_COVERAGE: uint32;
  /** @range 32928 32928 */
  readonly SAMPLE_COVERAGE: uint32;
  /** @range 16384 16384 */
  readonly COLOR_BUFFER_BIT: uint32;
  /** @range 256 256 */
  readonly DEPTH_BUFFER_BIT: uint32;
  /** @range 1024 1024 */
  readonly STENCIL_BUFFER_BIT: uint32;
  /** @range 0 0 */
  readonly NO_ERROR: uint32;
  /** @range 1280 1280 */
  readonly INVALID_ENUM: uint32;
  /** @range 1281 1281 */
  readonly INVALID_VALUE: uint32;
  /** @range 1282 1282 */
  readonly INVALID_OPERATION: uint32;
  /** @range 1285 1285 */
  readonly OUT_OF_MEMORY: uint32;
  /** @range 1286 1286 */
  readonly INVALID_FRAMEBUFFER_OPERATION: uint32;
  /** @range 37442 37442 */
  readonly CONTEXT_LOST_WEBGL: uint32;
  /** @range 34962 34962 */
  readonly ARRAY_BUFFER: uint32;
  /** @range 34963 34963 */
  readonly ELEMENT_ARRAY_BUFFER: uint32;
  /** @range 35040 35040 */
  readonly STREAM_DRAW: uint32;
  /** @range 35044 35044 */
  readonly STATIC_DRAW: uint32;
  /** @range 35048 35048 */
  readonly DYNAMIC_DRAW: uint32;
  /** @range 5120 5120 */
  readonly BYTE: uint32;
  /** @range 5121 5121 */
  readonly UNSIGNED_BYTE: uint32;
  /** @range 5122 5122 */
  readonly SHORT: uint32;
  /** @range 5123 5123 */
  readonly UNSIGNED_SHORT: uint32;
  /** @range 5124 5124 */
  readonly INT: uint32;
  /** @range 5125 5125 */
  readonly UNSIGNED_INT: uint32;
  /** @range 5126 5126 */
  readonly FLOAT: uint32;
  /** @range 32819 32819 */
  readonly UNSIGNED_SHORT_4_4_4_4: uint32;
  /** @range 32820 32820 */
  readonly UNSIGNED_SHORT_5_5_5_1: uint32;
  /** @range 33635 33635 */
  readonly UNSIGNED_SHORT_5_6_5: uint32;
  /** @range 35664 35664 */
  readonly FLOAT_VEC2: uint32;
  /** @range 35665 35665 */
  readonly FLOAT_VEC3: uint32;
  /** @range 35666 35666 */
  readonly FLOAT_VEC4: uint32;
  /** @range 35667 35667 */
  readonly INT_VEC2: uint32;
  /** @range 35668 35668 */
  readonly INT_VEC3: uint32;
  /** @range 35669 35669 */
  readonly INT_VEC4: uint32;
  /** @range 35670 35670 */
  readonly BOOL: uint32;
  /** @range 35671 35671 */
  readonly BOOL_VEC2: uint32;
  /** @range 35672 35672 */
  readonly BOOL_VEC3: uint32;
  /** @range 35673 35673 */
  readonly BOOL_VEC4: uint32;
  /** @range 35674 35674 */
  readonly FLOAT_MAT2: uint32;
  /** @range 35675 35675 */
  readonly FLOAT_MAT3: uint32;
  /** @range 35676 35676 */
  readonly FLOAT_MAT4: uint32;
  /** @range 35678 35678 */
  readonly SAMPLER_2D: uint32;
  /** @range 35680 35680 */
  readonly SAMPLER_CUBE: uint32;
  /** @range 6406 6406 */
  readonly ALPHA: uint32;
  /** @range 6407 6407 */
  readonly RGB: uint32;
  /** @range 6408 6408 */
  readonly RGBA: uint32;
  /** @range 6409 6409 */
  readonly LUMINANCE: uint32;
  /** @range 6410 6410 */
  readonly LUMINANCE_ALPHA: uint32;
  /** @range 6402 6402 */
  readonly DEPTH_COMPONENT: uint32;
  /** @range 34041 34041 */
  readonly DEPTH_STENCIL: uint32;
  /** @range 32854 32854 */
  readonly RGBA4: uint32;
  /** @range 32855 32855 */
  readonly RGB5_A1: uint32;
  /** @range 36194 36194 */
  readonly RGB565: uint32;
  /** @range 33189 33189 */
  readonly DEPTH_COMPONENT16: uint32;
  /** @range 36168 36168 */
  readonly STENCIL_INDEX8: uint32;
  /** @range 3553 3553 */
  readonly TEXTURE_2D: uint32;
  /** @range 34067 34067 */
  readonly TEXTURE_CUBE_MAP: uint32;
  /** @range 34069 34069 */
  readonly TEXTURE_CUBE_MAP_POSITIVE_X: uint32;
  /** @range 34070 34070 */
  readonly TEXTURE_CUBE_MAP_NEGATIVE_X: uint32;
  /** @range 34071 34071 */
  readonly TEXTURE_CUBE_MAP_POSITIVE_Y: uint32;
  /** @range 34072 34072 */
  readonly TEXTURE_CUBE_MAP_NEGATIVE_Y: uint32;
  /** @range 34073 34073 */
  readonly TEXTURE_CUBE_MAP_POSITIVE_Z: uint32;
  /** @range 34074 34074 */
  readonly TEXTURE_CUBE_MAP_NEGATIVE_Z: uint32;
  /** @range 33984 33984 */
  readonly TEXTURE0: uint32;
  /** @range 33985 33985 */
  readonly TEXTURE1: uint32;
  /** @range 33986 33986 */
  readonly TEXTURE2: uint32;
  /** @range 33987 33987 */
  readonly TEXTURE3: uint32;
  /** @range 33988 33988 */
  readonly TEXTURE4: uint32;
  /** @range 33989 33989 */
  readonly TEXTURE5: uint32;
  /** @range 33990 33990 */
  readonly TEXTURE6: uint32;
  /** @range 33991 33991 */
  readonly TEXTURE7: uint32;
  /** @range 10240 10240 */
  readonly TEXTURE_MAG_FILTER: uint32;
  /** @range 10241 10241 */
  readonly TEXTURE_MIN_FILTER: uint32;
  /** @range 10242 10242 */
  readonly TEXTURE_WRAP_S: uint32;
  /** @range 10243 10243 */
  readonly TEXTURE_WRAP_T: uint32;
  /** @range 9728 9728 */
  readonly NEAREST: uint32;
  /** @range 9729 9729 */
  readonly LINEAR: uint32;
  /** @range 9984 9984 */
  readonly NEAREST_MIPMAP_NEAREST: uint32;
  /** @range 9985 9985 */
  readonly LINEAR_MIPMAP_NEAREST: uint32;
  /** @range 9986 9986 */
  readonly NEAREST_MIPMAP_LINEAR: uint32;
  /** @range 9987 9987 */
  readonly LINEAR_MIPMAP_LINEAR: uint32;
  /** @range 10497 10497 */
  readonly REPEAT: uint32;
  /** @range 33071 33071 */
  readonly CLAMP_TO_EDGE: uint32;
  /** @range 33648 33648 */
  readonly MIRRORED_REPEAT: uint32;
  /** @range 36160 36160 */
  readonly FRAMEBUFFER: uint32;
  /** @range 36161 36161 */
  readonly RENDERBUFFER: uint32;
  /** @range 0 0 */
  readonly NONE: uint32;
  /** @range 36053 36053 */
  readonly FRAMEBUFFER_COMPLETE: uint32;
  /** @range 36054 36054 */
  readonly FRAMEBUFFER_INCOMPLETE_ATTACHMENT: uint32;
  /** @range 36055 36055 */
  readonly FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT: uint32;
  /** @range 36057 36057 */
  readonly FRAMEBUFFER_INCOMPLETE_DIMENSIONS: uint32;
  /** @range 36061 36061 */
  readonly FRAMEBUFFER_UNSUPPORTED: uint32;
  /** @range 3317 3317 */
  readonly UNPACK_ALIGNMENT: uint32;
  /** @range 3333 3333 */
  readonly PACK_ALIGNMENT: uint32;
  /** @range 37440 37440 */
  readonly UNPACK_FLIP_Y_WEBGL: uint32;
  /** @range 37441 37441 */
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL: uint32;
  /** @range 37443 37443 */
  readonly UNPACK_COLORSPACE_CONVERSION_WEBGL: uint32;
  /** @range 37444 37444 */
  readonly BROWSER_DEFAULT_WEBGL: uint32;
  /** @range 33170 33170 */
  readonly GENERATE_MIPMAP_HINT: uint32;
  /** @range 4352 4352 */
  readonly DONT_CARE: uint32;
  /** @range 4353 4353 */
  readonly FASTEST: uint32;
  /** @range 4354 4354 */
  readonly NICEST: uint32;
  readonly drawingBufferColorSpace: string;

  // Fixed-function state. GLfloat arguments accept every number unless a clause says otherwise.

  /** @requires this.TEXTURE0 <= texture && texture <= this.TEXTURE0 + 31 */
  activeTexture(texture: int): void;

  blendColor(red: float64, green: float64, blue: float64, alpha: float64): void;

  /** @requires mode === this.FUNC_ADD || mode === this.FUNC_SUBTRACT || mode === this.FUNC_REVERSE_SUBTRACT */
  blendEquation(mode: int): void;

  /**
   * @requires modeRGB === this.FUNC_ADD || modeRGB === this.FUNC_SUBTRACT || modeRGB === this.FUNC_REVERSE_SUBTRACT
   * @requires modeAlpha === this.FUNC_ADD || modeAlpha === this.FUNC_SUBTRACT || modeAlpha === this.FUNC_REVERSE_SUBTRACT
   */
  blendEquationSeparate(modeRGB: int, modeAlpha: int): void;

  /**
   * @requires sfactor === this.ZERO || sfactor === this.ONE || (this.SRC_COLOR <= sfactor && sfactor <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= sfactor && sfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires dfactor === this.ZERO || dfactor === this.ONE || (this.SRC_COLOR <= dfactor && dfactor <= this.ONE_MINUS_DST_COLOR) || (this.CONSTANT_COLOR <= dfactor && dfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= sfactor && sfactor <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= dfactor && dfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= dfactor && dfactor <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= sfactor && sfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   */
  blendFunc(sfactor: int, dfactor: int): void;

  /**
   * @requires srcRGB === this.ZERO || srcRGB === this.ONE || (this.SRC_COLOR <= srcRGB && srcRGB <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= srcRGB && srcRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires dstRGB === this.ZERO || dstRGB === this.ONE || (this.SRC_COLOR <= dstRGB && dstRGB <= this.ONE_MINUS_DST_COLOR) || (this.CONSTANT_COLOR <= dstRGB && dstRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires srcAlpha === this.ZERO || srcAlpha === this.ONE || (this.SRC_COLOR <= srcAlpha && srcAlpha <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= srcAlpha && srcAlpha <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires dstAlpha === this.ZERO || dstAlpha === this.ONE || (this.SRC_COLOR <= dstAlpha && dstAlpha <= this.ONE_MINUS_DST_COLOR) || (this.CONSTANT_COLOR <= dstAlpha && dstAlpha <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= srcRGB && srcRGB <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= dstRGB && dstRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= dstRGB && dstRGB <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= srcRGB && srcRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   */
  blendFuncSeparate(srcRGB: int, dstRGB: int, srcAlpha: int, dstAlpha: int): void;

  clearColor(red: float64, green: float64, blue: float64, alpha: float64): void;

  clearDepth(depth: float64): void;

  /** @requires Int32.MIN_VALUE <= s && s <= Int32.MAX_VALUE */
  clearStencil(s: int): void;

  /** @requires true */
  colorMask(red: boolean, green: boolean, blue: boolean, alpha: boolean): void;

  /** @requires mode === this.FRONT || mode === this.BACK || mode === this.FRONT_AND_BACK */
  cullFace(mode: int): void;

  /** @requires this.NEVER <= func && func <= this.ALWAYS */
  depthFunc(func: int): void;

  /** @requires true */
  depthMask(flag: boolean): void;

  /** @requires zNear <= zFar */
  depthRange(zNear: float64, zFar: float64): void;

  /** @requires cap === this.CULL_FACE || cap === this.BLEND || cap === this.DITHER || cap === this.STENCIL_TEST || cap === this.DEPTH_TEST || cap === this.SCISSOR_TEST || cap === this.POLYGON_OFFSET_FILL || cap === this.SAMPLE_ALPHA_TO_COVERAGE || cap === this.SAMPLE_COVERAGE */
  disable(cap: int): void;

  /** @requires cap === this.CULL_FACE || cap === this.BLEND || cap === this.DITHER || cap === this.STENCIL_TEST || cap === this.DEPTH_TEST || cap === this.SCISSOR_TEST || cap === this.POLYGON_OFFSET_FILL || cap === this.SAMPLE_ALPHA_TO_COVERAGE || cap === this.SAMPLE_COVERAGE */
  enable(cap: int): void;

  /** @requires mode === this.CW || mode === this.CCW */
  frontFace(mode: int): void;

  /**
   * @requires target === this.GENERATE_MIPMAP_HINT
   * @requires mode === this.FASTEST || mode === this.NICEST || mode === this.DONT_CARE
   */
  hint(target: int, mode: int): void;

  /** @requires cap === this.CULL_FACE || cap === this.BLEND || cap === this.DITHER || cap === this.STENCIL_TEST || cap === this.DEPTH_TEST || cap === this.SCISSOR_TEST || cap === this.POLYGON_OFFSET_FILL || cap === this.SAMPLE_ALPHA_TO_COVERAGE || cap === this.SAMPLE_COVERAGE */
  isEnabled(cap: int): boolean;

  /**
   * A smaller positive width can round to zero as a GLfloat.
   * @requires width >= Float32.MIN_VALUE
   */
  lineWidth(width: float64): void;

  polygonOffset(factor: float64, units: float64): void;

  sampleCoverage(value: float64, invert: boolean): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  scissor(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  viewport(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires this.NEVER <= func && func <= this.ALWAYS
   * @requires Int32.MIN_VALUE <= ref && ref <= Int32.MAX_VALUE
   */
  stencilFunc(func: int, ref: int, mask: uint32): void;

  /**
   * @requires face === this.FRONT || face === this.BACK || face === this.FRONT_AND_BACK
   * @requires this.NEVER <= func && func <= this.ALWAYS
   * @requires Int32.MIN_VALUE <= ref && ref <= Int32.MAX_VALUE
   */
  stencilFuncSeparate(face: int, func: int, ref: int, mask: uint32): void;

  stencilMask(mask: uint32): void;

  /** @requires face === this.FRONT || face === this.BACK || face === this.FRONT_AND_BACK */
  stencilMaskSeparate(face: int, mask: uint32): void;

  /**
   * @requires fail === this.ZERO || (this.KEEP <= fail && fail <= this.DECR) || fail === this.INVERT || fail === this.INCR_WRAP || fail === this.DECR_WRAP
   * @requires zfail === this.ZERO || (this.KEEP <= zfail && zfail <= this.DECR) || zfail === this.INVERT || zfail === this.INCR_WRAP || zfail === this.DECR_WRAP
   * @requires zpass === this.ZERO || (this.KEEP <= zpass && zpass <= this.DECR) || zpass === this.INVERT || zpass === this.INCR_WRAP || zpass === this.DECR_WRAP
   */
  stencilOp(fail: int, zfail: int, zpass: int): void;

  /**
   * @requires face === this.FRONT || face === this.BACK || face === this.FRONT_AND_BACK
   * @requires fail === this.ZERO || (this.KEEP <= fail && fail <= this.DECR) || fail === this.INVERT || fail === this.INCR_WRAP || fail === this.DECR_WRAP
   * @requires zfail === this.ZERO || (this.KEEP <= zfail && zfail <= this.DECR) || zfail === this.INVERT || zfail === this.INCR_WRAP || zfail === this.DECR_WRAP
   * @requires zpass === this.ZERO || (this.KEEP <= zpass && zpass <= this.DECR) || zpass === this.INVERT || zpass === this.INCR_WRAP || zpass === this.DECR_WRAP
   */
  stencilOpSeparate(face: int, fail: int, zfail: int, zpass: int): void;

  /**
   * Pass 1 or 0 for the two boolean parameters.
   * @requires ((pname === this.PACK_ALIGNMENT || pname === this.UNPACK_ALIGNMENT) && (param === 1 || param === 2 || param === 4 || param === 8)) || ((pname === this.UNPACK_FLIP_Y_WEBGL || pname === this.UNPACK_PREMULTIPLY_ALPHA_WEBGL) && Int32.MIN_VALUE <= param && param <= Int32.MAX_VALUE) || (pname === this.UNPACK_COLORSPACE_CONVERSION_WEBGL && (param === this.NONE || param === this.BROWSER_DEFAULT_WEBGL))
   */
  pixelStorei(pname: int, param: int): void;

  // Buffers and vertex attributes. The device limit on index is not checked.

  /**
   * Only the overload that takes a size.
   * @requires target === this.ARRAY_BUFFER || target === this.ELEMENT_ARRAY_BUFFER
   * @requires usage === this.STREAM_DRAW || usage === this.STATIC_DRAW || usage === this.DYNAMIC_DRAW
   */
  bufferData(target: int, size: NonNegativeInteger, usage: int): void;

  enableVertexAttribArray(index: uint32): void;

  disableVertexAttribArray(index: uint32): void;

  vertexAttrib1f(index: uint32, x: float64): void;

  vertexAttrib2f(index: uint32, x: float64, y: float64): void;

  vertexAttrib3f(index: uint32, x: float64, y: float64, z: float64): void;

  vertexAttrib4f(index: uint32, x: float64, y: float64, z: float64, w: float64): void;

  /**
   * @requires 1 <= size && size <= 4
   * @requires (this.BYTE <= type && type <= this.UNSIGNED_SHORT) || type === this.FLOAT
   * @requires stride <= 255
   * @requires (stride % 2 === 0 && offset % 2 === 0) || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires (stride % 4 === 0 && offset % 4 === 0) || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT
   */
  vertexAttribPointer(
    index: uint32,
    size: int,
    type: int,
    normalized: boolean,
    stride: NonNegativeInteger,
    offset: NonNegativeInteger,
  ): void;

  // Drawing. Offsets into the index buffer are in bytes.

  /** @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT */
  clear(mask: int): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   */
  drawArrays(mode: int, first: NonNegativeInteger, count: NonNegativeInteger): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires count <= Int32.MAX_VALUE
   * @requires type === this.UNSIGNED_BYTE || type === this.UNSIGNED_SHORT
   * @requires type !== this.UNSIGNED_SHORT || offset % 2 === 0
   */
  drawElements(mode: int, count: NonNegativeInteger, type: int, offset: NonNegativeInteger): void;

  /** @requires true */
  finish(): void;

  /** @requires true */
  flush(): void;

  // Textures. Size limits of the device and the bound texture are not checked.

  /** @requires target === this.TEXTURE_2D || target === this.TEXTURE_CUBE_MAP */
  generateMipmap(target: int): void;

  /**
   * @requires target === this.TEXTURE_2D || target === this.TEXTURE_CUBE_MAP
   * @requires Int32.MIN_VALUE <= param && param <= Int32.MAX_VALUE
   * @requires ((pname === this.TEXTURE_WRAP_S || pname === this.TEXTURE_WRAP_T) && (param === this.REPEAT || param === this.CLAMP_TO_EDGE || param === this.MIRRORED_REPEAT)) || (pname === this.TEXTURE_MAG_FILTER && (param === this.NEAREST || param === this.LINEAR)) || (pname === this.TEXTURE_MIN_FILTER && (param === this.NEAREST || param === this.LINEAR || (this.NEAREST_MIPMAP_NEAREST <= param && param <= this.LINEAR_MIPMAP_LINEAR)))
   */
  texParameteri(target: int, pname: int, param: int): void;

  /**
   * @requires target === this.TEXTURE_2D || (this.TEXTURE_CUBE_MAP_POSITIVE_X <= target && target <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z)
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires internalformat === this.ALPHA || internalformat === this.LUMINANCE || internalformat === this.LUMINANCE_ALPHA || internalformat === this.RGB || internalformat === this.RGBA
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires target === this.TEXTURE_2D || width === height
   * @requires level === 0 || ((width === 1 || width === 2 || width === 4 || width === 8 || width === 16 || width === 32 || width === 64 || width === 128 || width === 256 || width === 512 || width === 1024 || width === 2048 || width === 4096 || width === 8192 || width === 16384 || width === 32768 || width === 65536 || width === 131072 || width === 262144 || width === 524288 || width === 1048576 || width === 2097152 || width === 4194304 || width === 8388608 || width === 16777216 || width === 33554432 || width === 67108864 || width === 134217728 || width === 268435456 || width === 536870912 || width === 1073741824) && (height === 1 || height === 2 || height === 4 || height === 8 || height === 16 || height === 32 || height === 64 || height === 128 || height === 256 || height === 512 || height === 1024 || height === 2048 || height === 4096 || height === 8192 || height === 16384 || height === 32768 || height === 65536 || height === 131072 || height === 262144 || height === 524288 || height === 1048576 || height === 2097152 || height === 4194304 || height === 8388608 || height === 16777216 || height === 33554432 || height === 67108864 || height === 134217728 || height === 268435456 || height === 536870912 || height === 1073741824))
   * @requires border === 0
   */
  copyTexImage2D(
    target: int,
    level: int,
    internalformat: int,
    x: int,
    y: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    border: int,
  ): void;

  /**
   * @requires target === this.TEXTURE_2D || (this.TEXTURE_CUBE_MAP_POSITIVE_X <= target && target <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z)
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires 0 <= xoffset && xoffset <= Int32.MAX_VALUE
   * @requires 0 <= yoffset && yoffset <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  copyTexSubImage2D(
    target: int,
    level: int,
    xoffset: int,
    yoffset: int,
    x: int,
    y: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
  ): void;

  // Framebuffers and renderbuffers. MAX_RENDERBUFFER_SIZE and MAX_SAMPLES are not checked.

  /**
   * Zero means the call failed.
   * @requires target === this.FRAMEBUFFER
   * @ensures result === 0 || result === this.FRAMEBUFFER_COMPLETE || result === this.FRAMEBUFFER_INCOMPLETE_ATTACHMENT || result === this.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT || result === this.FRAMEBUFFER_INCOMPLETE_DIMENSIONS || result === this.FRAMEBUFFER_UNSUPPORTED
   */
  checkFramebufferStatus(target: int): uint32;

  /**
   * @requires target === this.RENDERBUFFER
   * @requires internalformat === this.RGBA4 || internalformat === this.RGB5_A1 || internalformat === this.RGB565 || internalformat === this.DEPTH_COMPONENT16 || internalformat === this.STENCIL_INDEX8 || internalformat === this.DEPTH_STENCIL
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  renderbufferStorage(target: int, internalformat: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  // Errors and context loss. Each call can return a different result.

  /** @ensures result === this.NO_ERROR || result === this.INVALID_ENUM || result === this.INVALID_VALUE || result === this.INVALID_OPERATION || result === this.OUT_OF_MEMORY || result === this.INVALID_FRAMEBUFFER_OPERATION || result === this.CONTEXT_LOST_WEBGL */
  getError(): uint32;

  /** @requires true */
  isContextLost(): boolean;
}

interface WebGL2RenderingContext {
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferWidth: uint32;
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferHeight: uint32;
  readonly drawingBufferFormat: uint32;

  /** @range 0 0 */
  readonly ZERO: uint32;
  /** @range 1 1 */
  readonly ONE: uint32;
  /** @range 0 0 */
  readonly POINTS: uint32;
  /** @range 1 1 */
  readonly LINES: uint32;
  /** @range 2 2 */
  readonly LINE_LOOP: uint32;
  /** @range 3 3 */
  readonly LINE_STRIP: uint32;
  /** @range 4 4 */
  readonly TRIANGLES: uint32;
  /** @range 5 5 */
  readonly TRIANGLE_STRIP: uint32;
  /** @range 6 6 */
  readonly TRIANGLE_FAN: uint32;
  /** @range 512 512 */
  readonly NEVER: uint32;
  /** @range 513 513 */
  readonly LESS: uint32;
  /** @range 514 514 */
  readonly EQUAL: uint32;
  /** @range 515 515 */
  readonly LEQUAL: uint32;
  /** @range 516 516 */
  readonly GREATER: uint32;
  /** @range 517 517 */
  readonly NOTEQUAL: uint32;
  /** @range 518 518 */
  readonly GEQUAL: uint32;
  /** @range 519 519 */
  readonly ALWAYS: uint32;
  /** @range 768 768 */
  readonly SRC_COLOR: uint32;
  /** @range 769 769 */
  readonly ONE_MINUS_SRC_COLOR: uint32;
  /** @range 770 770 */
  readonly SRC_ALPHA: uint32;
  /** @range 771 771 */
  readonly ONE_MINUS_SRC_ALPHA: uint32;
  /** @range 772 772 */
  readonly DST_ALPHA: uint32;
  /** @range 773 773 */
  readonly ONE_MINUS_DST_ALPHA: uint32;
  /** @range 774 774 */
  readonly DST_COLOR: uint32;
  /** @range 775 775 */
  readonly ONE_MINUS_DST_COLOR: uint32;
  /** @range 776 776 */
  readonly SRC_ALPHA_SATURATE: uint32;
  /** @range 32769 32769 */
  readonly CONSTANT_COLOR: uint32;
  /** @range 32770 32770 */
  readonly ONE_MINUS_CONSTANT_COLOR: uint32;
  /** @range 32771 32771 */
  readonly CONSTANT_ALPHA: uint32;
  /** @range 32772 32772 */
  readonly ONE_MINUS_CONSTANT_ALPHA: uint32;
  /** @range 32774 32774 */
  readonly FUNC_ADD: uint32;
  /** @range 32778 32778 */
  readonly FUNC_SUBTRACT: uint32;
  /** @range 32779 32779 */
  readonly FUNC_REVERSE_SUBTRACT: uint32;
  /** @range 7680 7680 */
  readonly KEEP: uint32;
  /** @range 7681 7681 */
  readonly REPLACE: uint32;
  /** @range 7682 7682 */
  readonly INCR: uint32;
  /** @range 7683 7683 */
  readonly DECR: uint32;
  /** @range 5386 5386 */
  readonly INVERT: uint32;
  /** @range 34055 34055 */
  readonly INCR_WRAP: uint32;
  /** @range 34056 34056 */
  readonly DECR_WRAP: uint32;
  /** @range 1028 1028 */
  readonly FRONT: uint32;
  /** @range 1029 1029 */
  readonly BACK: uint32;
  /** @range 1032 1032 */
  readonly FRONT_AND_BACK: uint32;
  /** @range 2304 2304 */
  readonly CW: uint32;
  /** @range 2305 2305 */
  readonly CCW: uint32;
  /** @range 2884 2884 */
  readonly CULL_FACE: uint32;
  /** @range 3042 3042 */
  readonly BLEND: uint32;
  /** @range 3024 3024 */
  readonly DITHER: uint32;
  /** @range 2960 2960 */
  readonly STENCIL_TEST: uint32;
  /** @range 2929 2929 */
  readonly DEPTH_TEST: uint32;
  /** @range 3089 3089 */
  readonly SCISSOR_TEST: uint32;
  /** @range 32823 32823 */
  readonly POLYGON_OFFSET_FILL: uint32;
  /** @range 32926 32926 */
  readonly SAMPLE_ALPHA_TO_COVERAGE: uint32;
  /** @range 32928 32928 */
  readonly SAMPLE_COVERAGE: uint32;
  /** @range 16384 16384 */
  readonly COLOR_BUFFER_BIT: uint32;
  /** @range 256 256 */
  readonly DEPTH_BUFFER_BIT: uint32;
  /** @range 1024 1024 */
  readonly STENCIL_BUFFER_BIT: uint32;
  /** @range 0 0 */
  readonly NO_ERROR: uint32;
  /** @range 1280 1280 */
  readonly INVALID_ENUM: uint32;
  /** @range 1281 1281 */
  readonly INVALID_VALUE: uint32;
  /** @range 1282 1282 */
  readonly INVALID_OPERATION: uint32;
  /** @range 1285 1285 */
  readonly OUT_OF_MEMORY: uint32;
  /** @range 1286 1286 */
  readonly INVALID_FRAMEBUFFER_OPERATION: uint32;
  /** @range 37442 37442 */
  readonly CONTEXT_LOST_WEBGL: uint32;
  /** @range 34962 34962 */
  readonly ARRAY_BUFFER: uint32;
  /** @range 34963 34963 */
  readonly ELEMENT_ARRAY_BUFFER: uint32;
  /** @range 35040 35040 */
  readonly STREAM_DRAW: uint32;
  /** @range 35044 35044 */
  readonly STATIC_DRAW: uint32;
  /** @range 35048 35048 */
  readonly DYNAMIC_DRAW: uint32;
  /** @range 5120 5120 */
  readonly BYTE: uint32;
  /** @range 5121 5121 */
  readonly UNSIGNED_BYTE: uint32;
  /** @range 5122 5122 */
  readonly SHORT: uint32;
  /** @range 5123 5123 */
  readonly UNSIGNED_SHORT: uint32;
  /** @range 5124 5124 */
  readonly INT: uint32;
  /** @range 5125 5125 */
  readonly UNSIGNED_INT: uint32;
  /** @range 5126 5126 */
  readonly FLOAT: uint32;
  /** @range 32819 32819 */
  readonly UNSIGNED_SHORT_4_4_4_4: uint32;
  /** @range 32820 32820 */
  readonly UNSIGNED_SHORT_5_5_5_1: uint32;
  /** @range 33635 33635 */
  readonly UNSIGNED_SHORT_5_6_5: uint32;
  /** @range 35664 35664 */
  readonly FLOAT_VEC2: uint32;
  /** @range 35665 35665 */
  readonly FLOAT_VEC3: uint32;
  /** @range 35666 35666 */
  readonly FLOAT_VEC4: uint32;
  /** @range 35667 35667 */
  readonly INT_VEC2: uint32;
  /** @range 35668 35668 */
  readonly INT_VEC3: uint32;
  /** @range 35669 35669 */
  readonly INT_VEC4: uint32;
  /** @range 35670 35670 */
  readonly BOOL: uint32;
  /** @range 35671 35671 */
  readonly BOOL_VEC2: uint32;
  /** @range 35672 35672 */
  readonly BOOL_VEC3: uint32;
  /** @range 35673 35673 */
  readonly BOOL_VEC4: uint32;
  /** @range 35674 35674 */
  readonly FLOAT_MAT2: uint32;
  /** @range 35675 35675 */
  readonly FLOAT_MAT3: uint32;
  /** @range 35676 35676 */
  readonly FLOAT_MAT4: uint32;
  /** @range 35678 35678 */
  readonly SAMPLER_2D: uint32;
  /** @range 35680 35680 */
  readonly SAMPLER_CUBE: uint32;
  /** @range 6406 6406 */
  readonly ALPHA: uint32;
  /** @range 6407 6407 */
  readonly RGB: uint32;
  /** @range 6408 6408 */
  readonly RGBA: uint32;
  /** @range 6409 6409 */
  readonly LUMINANCE: uint32;
  /** @range 6410 6410 */
  readonly LUMINANCE_ALPHA: uint32;
  /** @range 6402 6402 */
  readonly DEPTH_COMPONENT: uint32;
  /** @range 34041 34041 */
  readonly DEPTH_STENCIL: uint32;
  /** @range 32854 32854 */
  readonly RGBA4: uint32;
  /** @range 32855 32855 */
  readonly RGB5_A1: uint32;
  /** @range 36194 36194 */
  readonly RGB565: uint32;
  /** @range 33189 33189 */
  readonly DEPTH_COMPONENT16: uint32;
  /** @range 36168 36168 */
  readonly STENCIL_INDEX8: uint32;
  /** @range 3553 3553 */
  readonly TEXTURE_2D: uint32;
  /** @range 34067 34067 */
  readonly TEXTURE_CUBE_MAP: uint32;
  /** @range 34069 34069 */
  readonly TEXTURE_CUBE_MAP_POSITIVE_X: uint32;
  /** @range 34070 34070 */
  readonly TEXTURE_CUBE_MAP_NEGATIVE_X: uint32;
  /** @range 34071 34071 */
  readonly TEXTURE_CUBE_MAP_POSITIVE_Y: uint32;
  /** @range 34072 34072 */
  readonly TEXTURE_CUBE_MAP_NEGATIVE_Y: uint32;
  /** @range 34073 34073 */
  readonly TEXTURE_CUBE_MAP_POSITIVE_Z: uint32;
  /** @range 34074 34074 */
  readonly TEXTURE_CUBE_MAP_NEGATIVE_Z: uint32;
  /** @range 33984 33984 */
  readonly TEXTURE0: uint32;
  /** @range 33985 33985 */
  readonly TEXTURE1: uint32;
  /** @range 33986 33986 */
  readonly TEXTURE2: uint32;
  /** @range 33987 33987 */
  readonly TEXTURE3: uint32;
  /** @range 33988 33988 */
  readonly TEXTURE4: uint32;
  /** @range 33989 33989 */
  readonly TEXTURE5: uint32;
  /** @range 33990 33990 */
  readonly TEXTURE6: uint32;
  /** @range 33991 33991 */
  readonly TEXTURE7: uint32;
  /** @range 10240 10240 */
  readonly TEXTURE_MAG_FILTER: uint32;
  /** @range 10241 10241 */
  readonly TEXTURE_MIN_FILTER: uint32;
  /** @range 10242 10242 */
  readonly TEXTURE_WRAP_S: uint32;
  /** @range 10243 10243 */
  readonly TEXTURE_WRAP_T: uint32;
  /** @range 9728 9728 */
  readonly NEAREST: uint32;
  /** @range 9729 9729 */
  readonly LINEAR: uint32;
  /** @range 9984 9984 */
  readonly NEAREST_MIPMAP_NEAREST: uint32;
  /** @range 9985 9985 */
  readonly LINEAR_MIPMAP_NEAREST: uint32;
  /** @range 9986 9986 */
  readonly NEAREST_MIPMAP_LINEAR: uint32;
  /** @range 9987 9987 */
  readonly LINEAR_MIPMAP_LINEAR: uint32;
  /** @range 10497 10497 */
  readonly REPEAT: uint32;
  /** @range 33071 33071 */
  readonly CLAMP_TO_EDGE: uint32;
  /** @range 33648 33648 */
  readonly MIRRORED_REPEAT: uint32;
  /** @range 36160 36160 */
  readonly FRAMEBUFFER: uint32;
  /** @range 36161 36161 */
  readonly RENDERBUFFER: uint32;
  /** @range 0 0 */
  readonly NONE: uint32;
  /** @range 36053 36053 */
  readonly FRAMEBUFFER_COMPLETE: uint32;
  /** @range 36054 36054 */
  readonly FRAMEBUFFER_INCOMPLETE_ATTACHMENT: uint32;
  /** @range 36055 36055 */
  readonly FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT: uint32;
  /** @range 36057 36057 */
  readonly FRAMEBUFFER_INCOMPLETE_DIMENSIONS: uint32;
  /** @range 36061 36061 */
  readonly FRAMEBUFFER_UNSUPPORTED: uint32;
  /** @range 3317 3317 */
  readonly UNPACK_ALIGNMENT: uint32;
  /** @range 3333 3333 */
  readonly PACK_ALIGNMENT: uint32;
  /** @range 37440 37440 */
  readonly UNPACK_FLIP_Y_WEBGL: uint32;
  /** @range 37441 37441 */
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL: uint32;
  /** @range 37443 37443 */
  readonly UNPACK_COLORSPACE_CONVERSION_WEBGL: uint32;
  /** @range 37444 37444 */
  readonly BROWSER_DEFAULT_WEBGL: uint32;
  /** @range 33170 33170 */
  readonly GENERATE_MIPMAP_HINT: uint32;
  /** @range 4352 4352 */
  readonly DONT_CARE: uint32;
  /** @range 4353 4353 */
  readonly FASTEST: uint32;
  /** @range 4354 4354 */
  readonly NICEST: uint32;
  /** @range 32775 32775 */
  readonly MIN: uint32;
  /** @range 32776 32776 */
  readonly MAX: uint32;
  /** @range 35977 35977 */
  readonly RASTERIZER_DISCARD: uint32;
  /** @range 35723 35723 */
  readonly FRAGMENT_SHADER_DERIVATIVE_HINT: uint32;
  /** @range Uint32.MAX_VALUE Uint32.MAX_VALUE */
  readonly INVALID_INDEX: uint32;
  /** @range 36662 36662 */
  readonly COPY_READ_BUFFER: uint32;
  /** @range 36663 36663 */
  readonly COPY_WRITE_BUFFER: uint32;
  /** @range 35051 35051 */
  readonly PIXEL_PACK_BUFFER: uint32;
  /** @range 35052 35052 */
  readonly PIXEL_UNPACK_BUFFER: uint32;
  /** @range 35982 35982 */
  readonly TRANSFORM_FEEDBACK_BUFFER: uint32;
  /** @range 35345 35345 */
  readonly UNIFORM_BUFFER: uint32;
  /** @range 35041 35041 */
  readonly STREAM_READ: uint32;
  /** @range 35042 35042 */
  readonly STREAM_COPY: uint32;
  /** @range 35045 35045 */
  readonly STATIC_READ: uint32;
  /** @range 35046 35046 */
  readonly STATIC_COPY: uint32;
  /** @range 35049 35049 */
  readonly DYNAMIC_READ: uint32;
  /** @range 35050 35050 */
  readonly DYNAMIC_COPY: uint32;
  /** @range 5131 5131 */
  readonly HALF_FLOAT: uint32;
  /** @range 33640 33640 */
  readonly UNSIGNED_INT_2_10_10_10_REV: uint32;
  /** @range 36255 36255 */
  readonly INT_2_10_10_10_REV: uint32;
  /** @range 35899 35899 */
  readonly UNSIGNED_INT_10F_11F_11F_REV: uint32;
  /** @range 35902 35902 */
  readonly UNSIGNED_INT_5_9_9_9_REV: uint32;
  /** @range 34042 34042 */
  readonly UNSIGNED_INT_24_8: uint32;
  /** @range 36269 36269 */
  readonly FLOAT_32_UNSIGNED_INT_24_8_REV: uint32;
  /** @range 36294 36294 */
  readonly UNSIGNED_INT_VEC2: uint32;
  /** @range 36295 36295 */
  readonly UNSIGNED_INT_VEC3: uint32;
  /** @range 36296 36296 */
  readonly UNSIGNED_INT_VEC4: uint32;
  /** @range 35685 35685 */
  readonly FLOAT_MAT2x3: uint32;
  /** @range 35686 35686 */
  readonly FLOAT_MAT2x4: uint32;
  /** @range 35687 35687 */
  readonly FLOAT_MAT3x2: uint32;
  /** @range 35688 35688 */
  readonly FLOAT_MAT3x4: uint32;
  /** @range 35689 35689 */
  readonly FLOAT_MAT4x2: uint32;
  /** @range 35690 35690 */
  readonly FLOAT_MAT4x3: uint32;
  /** @range 6403 6403 */
  readonly RED: uint32;
  /** @range 33319 33319 */
  readonly RG: uint32;
  /** @range 36244 36244 */
  readonly RED_INTEGER: uint32;
  /** @range 33320 33320 */
  readonly RG_INTEGER: uint32;
  /** @range 36248 36248 */
  readonly RGB_INTEGER: uint32;
  /** @range 36249 36249 */
  readonly RGBA_INTEGER: uint32;
  /** @range 33321 33321 */
  readonly R8: uint32;
  /** @range 33323 33323 */
  readonly RG8: uint32;
  /** @range 32849 32849 */
  readonly RGB8: uint32;
  /** @range 32856 32856 */
  readonly RGBA8: uint32;
  /** @range 35905 35905 */
  readonly SRGB8: uint32;
  /** @range 35907 35907 */
  readonly SRGB8_ALPHA8: uint32;
  /** @range 36756 36756 */
  readonly R8_SNORM: uint32;
  /** @range 36757 36757 */
  readonly RG8_SNORM: uint32;
  /** @range 36758 36758 */
  readonly RGB8_SNORM: uint32;
  /** @range 36759 36759 */
  readonly RGBA8_SNORM: uint32;
  /** @range 32857 32857 */
  readonly RGB10_A2: uint32;
  /** @range 36975 36975 */
  readonly RGB10_A2UI: uint32;
  /** @range 33325 33325 */
  readonly R16F: uint32;
  /** @range 33327 33327 */
  readonly RG16F: uint32;
  /** @range 34843 34843 */
  readonly RGB16F: uint32;
  /** @range 34842 34842 */
  readonly RGBA16F: uint32;
  /** @range 33326 33326 */
  readonly R32F: uint32;
  /** @range 33328 33328 */
  readonly RG32F: uint32;
  /** @range 34837 34837 */
  readonly RGB32F: uint32;
  /** @range 34836 34836 */
  readonly RGBA32F: uint32;
  /** @range 35898 35898 */
  readonly R11F_G11F_B10F: uint32;
  /** @range 35901 35901 */
  readonly RGB9_E5: uint32;
  /** @range 33329 33329 */
  readonly R8I: uint32;
  /** @range 33330 33330 */
  readonly R8UI: uint32;
  /** @range 33331 33331 */
  readonly R16I: uint32;
  /** @range 33332 33332 */
  readonly R16UI: uint32;
  /** @range 33333 33333 */
  readonly R32I: uint32;
  /** @range 33334 33334 */
  readonly R32UI: uint32;
  /** @range 33335 33335 */
  readonly RG8I: uint32;
  /** @range 33336 33336 */
  readonly RG8UI: uint32;
  /** @range 33337 33337 */
  readonly RG16I: uint32;
  /** @range 33338 33338 */
  readonly RG16UI: uint32;
  /** @range 33339 33339 */
  readonly RG32I: uint32;
  /** @range 33340 33340 */
  readonly RG32UI: uint32;
  /** @range 36239 36239 */
  readonly RGB8I: uint32;
  /** @range 36221 36221 */
  readonly RGB8UI: uint32;
  /** @range 36233 36233 */
  readonly RGB16I: uint32;
  /** @range 36215 36215 */
  readonly RGB16UI: uint32;
  /** @range 36227 36227 */
  readonly RGB32I: uint32;
  /** @range 36209 36209 */
  readonly RGB32UI: uint32;
  /** @range 36238 36238 */
  readonly RGBA8I: uint32;
  /** @range 36220 36220 */
  readonly RGBA8UI: uint32;
  /** @range 36232 36232 */
  readonly RGBA16I: uint32;
  /** @range 36214 36214 */
  readonly RGBA16UI: uint32;
  /** @range 36226 36226 */
  readonly RGBA32I: uint32;
  /** @range 36208 36208 */
  readonly RGBA32UI: uint32;
  /** @range 33190 33190 */
  readonly DEPTH_COMPONENT24: uint32;
  /** @range 36012 36012 */
  readonly DEPTH_COMPONENT32F: uint32;
  /** @range 35056 35056 */
  readonly DEPTH24_STENCIL8: uint32;
  /** @range 36013 36013 */
  readonly DEPTH32F_STENCIL8: uint32;
  /** @range 32879 32879 */
  readonly TEXTURE_3D: uint32;
  /** @range 35866 35866 */
  readonly TEXTURE_2D_ARRAY: uint32;
  /** @range 32882 32882 */
  readonly TEXTURE_WRAP_R: uint32;
  /** @range 33082 33082 */
  readonly TEXTURE_MIN_LOD: uint32;
  /** @range 33083 33083 */
  readonly TEXTURE_MAX_LOD: uint32;
  /** @range 33084 33084 */
  readonly TEXTURE_BASE_LEVEL: uint32;
  /** @range 33085 33085 */
  readonly TEXTURE_MAX_LEVEL: uint32;
  /** @range 34892 34892 */
  readonly TEXTURE_COMPARE_MODE: uint32;
  /** @range 34893 34893 */
  readonly TEXTURE_COMPARE_FUNC: uint32;
  /** @range 34894 34894 */
  readonly COMPARE_REF_TO_TEXTURE: uint32;
  /** @range 36008 36008 */
  readonly READ_FRAMEBUFFER: uint32;
  /** @range 36009 36009 */
  readonly DRAW_FRAMEBUFFER: uint32;
  /** @range 36182 36182 */
  readonly FRAMEBUFFER_INCOMPLETE_MULTISAMPLE: uint32;
  /** @range 36064 36064 */
  readonly COLOR_ATTACHMENT0: uint32;
  /** @range 36065 36065 */
  readonly COLOR_ATTACHMENT1: uint32;
  /** @range 36066 36066 */
  readonly COLOR_ATTACHMENT2: uint32;
  /** @range 36067 36067 */
  readonly COLOR_ATTACHMENT3: uint32;
  /** @range 3330 3330 */
  readonly PACK_ROW_LENGTH: uint32;
  /** @range 3331 3331 */
  readonly PACK_SKIP_ROWS: uint32;
  /** @range 3332 3332 */
  readonly PACK_SKIP_PIXELS: uint32;
  /** @range 3314 3314 */
  readonly UNPACK_ROW_LENGTH: uint32;
  /** @range 32878 32878 */
  readonly UNPACK_IMAGE_HEIGHT: uint32;
  /** @range 3315 3315 */
  readonly UNPACK_SKIP_ROWS: uint32;
  /** @range 3316 3316 */
  readonly UNPACK_SKIP_PIXELS: uint32;
  /** @range 32877 32877 */
  readonly UNPACK_SKIP_IMAGES: uint32;
  /** @range 35887 35887 */
  readonly ANY_SAMPLES_PASSED: uint32;
  /** @range 36202 36202 */
  readonly ANY_SAMPLES_PASSED_CONSERVATIVE: uint32;
  /** @range 35976 35976 */
  readonly TRANSFORM_FEEDBACK_PRIMITIVES_WRITTEN: uint32;
  readonly drawingBufferColorSpace: string;

  // Fixed-function state. GLfloat arguments accept every number unless a clause says otherwise.

  /** @requires this.TEXTURE0 <= texture && texture <= this.TEXTURE0 + 31 */
  activeTexture(texture: int): void;

  blendColor(red: float64, green: float64, blue: float64, alpha: float64): void;

  /** @requires mode === this.FUNC_ADD || mode === this.FUNC_SUBTRACT || mode === this.FUNC_REVERSE_SUBTRACT || mode === this.MIN || mode === this.MAX */
  blendEquation(mode: int): void;

  /**
   * @requires modeRGB === this.FUNC_ADD || modeRGB === this.FUNC_SUBTRACT || modeRGB === this.FUNC_REVERSE_SUBTRACT || modeRGB === this.MIN || modeRGB === this.MAX
   * @requires modeAlpha === this.FUNC_ADD || modeAlpha === this.FUNC_SUBTRACT || modeAlpha === this.FUNC_REVERSE_SUBTRACT || modeAlpha === this.MIN || modeAlpha === this.MAX
   */
  blendEquationSeparate(modeRGB: int, modeAlpha: int): void;

  /**
   * @requires sfactor === this.ZERO || sfactor === this.ONE || (this.SRC_COLOR <= sfactor && sfactor <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= sfactor && sfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires dfactor === this.ZERO || dfactor === this.ONE || (this.SRC_COLOR <= dfactor && dfactor <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= dfactor && dfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= sfactor && sfactor <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= dfactor && dfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= dfactor && dfactor <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= sfactor && sfactor <= this.ONE_MINUS_CONSTANT_ALPHA)
   */
  blendFunc(sfactor: int, dfactor: int): void;

  /**
   * @requires srcRGB === this.ZERO || srcRGB === this.ONE || (this.SRC_COLOR <= srcRGB && srcRGB <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= srcRGB && srcRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires dstRGB === this.ZERO || dstRGB === this.ONE || (this.SRC_COLOR <= dstRGB && dstRGB <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= dstRGB && dstRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires srcAlpha === this.ZERO || srcAlpha === this.ONE || (this.SRC_COLOR <= srcAlpha && srcAlpha <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= srcAlpha && srcAlpha <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires dstAlpha === this.ZERO || dstAlpha === this.ONE || (this.SRC_COLOR <= dstAlpha && dstAlpha <= this.SRC_ALPHA_SATURATE) || (this.CONSTANT_COLOR <= dstAlpha && dstAlpha <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= srcRGB && srcRGB <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= dstRGB && dstRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   * @requires !(this.CONSTANT_COLOR <= dstRGB && dstRGB <= this.ONE_MINUS_CONSTANT_COLOR && this.CONSTANT_ALPHA <= srcRGB && srcRGB <= this.ONE_MINUS_CONSTANT_ALPHA)
   */
  blendFuncSeparate(srcRGB: int, dstRGB: int, srcAlpha: int, dstAlpha: int): void;

  clearColor(red: float64, green: float64, blue: float64, alpha: float64): void;

  clearDepth(depth: float64): void;

  /** @requires Int32.MIN_VALUE <= s && s <= Int32.MAX_VALUE */
  clearStencil(s: int): void;

  /** @requires true */
  colorMask(red: boolean, green: boolean, blue: boolean, alpha: boolean): void;

  /** @requires mode === this.FRONT || mode === this.BACK || mode === this.FRONT_AND_BACK */
  cullFace(mode: int): void;

  /** @requires this.NEVER <= func && func <= this.ALWAYS */
  depthFunc(func: int): void;

  /** @requires true */
  depthMask(flag: boolean): void;

  /** @requires zNear <= zFar */
  depthRange(zNear: float64, zFar: float64): void;

  /** @requires cap === this.CULL_FACE || cap === this.BLEND || cap === this.DITHER || cap === this.STENCIL_TEST || cap === this.DEPTH_TEST || cap === this.SCISSOR_TEST || cap === this.POLYGON_OFFSET_FILL || cap === this.SAMPLE_ALPHA_TO_COVERAGE || cap === this.SAMPLE_COVERAGE || cap === this.RASTERIZER_DISCARD */
  disable(cap: int): void;

  /** @requires cap === this.CULL_FACE || cap === this.BLEND || cap === this.DITHER || cap === this.STENCIL_TEST || cap === this.DEPTH_TEST || cap === this.SCISSOR_TEST || cap === this.POLYGON_OFFSET_FILL || cap === this.SAMPLE_ALPHA_TO_COVERAGE || cap === this.SAMPLE_COVERAGE || cap === this.RASTERIZER_DISCARD */
  enable(cap: int): void;

  /** @requires mode === this.CW || mode === this.CCW */
  frontFace(mode: int): void;

  /**
   * @requires target === this.GENERATE_MIPMAP_HINT || target === this.FRAGMENT_SHADER_DERIVATIVE_HINT
   * @requires mode === this.FASTEST || mode === this.NICEST || mode === this.DONT_CARE
   */
  hint(target: int, mode: int): void;

  /** @requires cap === this.CULL_FACE || cap === this.BLEND || cap === this.DITHER || cap === this.STENCIL_TEST || cap === this.DEPTH_TEST || cap === this.SCISSOR_TEST || cap === this.POLYGON_OFFSET_FILL || cap === this.SAMPLE_ALPHA_TO_COVERAGE || cap === this.SAMPLE_COVERAGE || cap === this.RASTERIZER_DISCARD */
  isEnabled(cap: int): boolean;

  /**
   * A smaller positive width can round to zero as a GLfloat.
   * @requires width >= Float32.MIN_VALUE
   */
  lineWidth(width: float64): void;

  polygonOffset(factor: float64, units: float64): void;

  sampleCoverage(value: float64, invert: boolean): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  scissor(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  viewport(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires this.NEVER <= func && func <= this.ALWAYS
   * @requires Int32.MIN_VALUE <= ref && ref <= Int32.MAX_VALUE
   */
  stencilFunc(func: int, ref: int, mask: uint32): void;

  /**
   * @requires face === this.FRONT || face === this.BACK || face === this.FRONT_AND_BACK
   * @requires this.NEVER <= func && func <= this.ALWAYS
   * @requires Int32.MIN_VALUE <= ref && ref <= Int32.MAX_VALUE
   */
  stencilFuncSeparate(face: int, func: int, ref: int, mask: uint32): void;

  stencilMask(mask: uint32): void;

  /** @requires face === this.FRONT || face === this.BACK || face === this.FRONT_AND_BACK */
  stencilMaskSeparate(face: int, mask: uint32): void;

  /**
   * @requires fail === this.ZERO || (this.KEEP <= fail && fail <= this.DECR) || fail === this.INVERT || fail === this.INCR_WRAP || fail === this.DECR_WRAP
   * @requires zfail === this.ZERO || (this.KEEP <= zfail && zfail <= this.DECR) || zfail === this.INVERT || zfail === this.INCR_WRAP || zfail === this.DECR_WRAP
   * @requires zpass === this.ZERO || (this.KEEP <= zpass && zpass <= this.DECR) || zpass === this.INVERT || zpass === this.INCR_WRAP || zpass === this.DECR_WRAP
   */
  stencilOp(fail: int, zfail: int, zpass: int): void;

  /**
   * @requires face === this.FRONT || face === this.BACK || face === this.FRONT_AND_BACK
   * @requires fail === this.ZERO || (this.KEEP <= fail && fail <= this.DECR) || fail === this.INVERT || fail === this.INCR_WRAP || fail === this.DECR_WRAP
   * @requires zfail === this.ZERO || (this.KEEP <= zfail && zfail <= this.DECR) || zfail === this.INVERT || zfail === this.INCR_WRAP || zfail === this.DECR_WRAP
   * @requires zpass === this.ZERO || (this.KEEP <= zpass && zpass <= this.DECR) || zpass === this.INVERT || zpass === this.INCR_WRAP || zpass === this.DECR_WRAP
   */
  stencilOpSeparate(face: int, fail: int, zfail: int, zpass: int): void;

  /**
   * Pass 1 or 0 for the two boolean parameters.
   * @requires ((pname === this.PACK_ALIGNMENT || pname === this.UNPACK_ALIGNMENT) && (param === 1 || param === 2 || param === 4 || param === 8)) || ((pname === this.UNPACK_FLIP_Y_WEBGL || pname === this.UNPACK_PREMULTIPLY_ALPHA_WEBGL) && Int32.MIN_VALUE <= param && param <= Int32.MAX_VALUE) || (pname === this.UNPACK_COLORSPACE_CONVERSION_WEBGL && (param === this.NONE || param === this.BROWSER_DEFAULT_WEBGL)) || ((pname === this.PACK_ROW_LENGTH || pname === this.PACK_SKIP_ROWS || pname === this.PACK_SKIP_PIXELS || pname === this.UNPACK_ROW_LENGTH || pname === this.UNPACK_IMAGE_HEIGHT || pname === this.UNPACK_SKIP_ROWS || pname === this.UNPACK_SKIP_PIXELS || pname === this.UNPACK_SKIP_IMAGES) && 0 <= param && param <= Int32.MAX_VALUE)
   */
  pixelStorei(pname: int, param: int): void;

  // Buffers and vertex attributes. The device limit on index is not checked.

  /**
   * Only the overload that takes a size.
   * @requires target === this.ARRAY_BUFFER || target === this.ELEMENT_ARRAY_BUFFER || target === this.COPY_READ_BUFFER || target === this.COPY_WRITE_BUFFER || target === this.PIXEL_PACK_BUFFER || target === this.PIXEL_UNPACK_BUFFER || target === this.TRANSFORM_FEEDBACK_BUFFER || target === this.UNIFORM_BUFFER
   * @requires usage === this.STREAM_DRAW || usage === this.STATIC_DRAW || usage === this.DYNAMIC_DRAW || usage === this.STREAM_READ || usage === this.STATIC_READ || usage === this.DYNAMIC_READ || usage === this.STREAM_COPY || usage === this.STATIC_COPY || usage === this.DYNAMIC_COPY
   */
  bufferData(target: int, size: NonNegativeInteger, usage: int): void;

  /**
   * Ranges cannot overlap within one buffer. Two targets can also share a buffer, which is not checked.
   * @requires readTarget === this.ARRAY_BUFFER || readTarget === this.ELEMENT_ARRAY_BUFFER || readTarget === this.COPY_READ_BUFFER || readTarget === this.COPY_WRITE_BUFFER || readTarget === this.PIXEL_PACK_BUFFER || readTarget === this.PIXEL_UNPACK_BUFFER || readTarget === this.TRANSFORM_FEEDBACK_BUFFER || readTarget === this.UNIFORM_BUFFER
   * @requires writeTarget === this.ARRAY_BUFFER || writeTarget === this.ELEMENT_ARRAY_BUFFER || writeTarget === this.COPY_READ_BUFFER || writeTarget === this.COPY_WRITE_BUFFER || writeTarget === this.PIXEL_PACK_BUFFER || writeTarget === this.PIXEL_UNPACK_BUFFER || writeTarget === this.TRANSFORM_FEEDBACK_BUFFER || writeTarget === this.UNIFORM_BUFFER
   * @requires readTarget !== writeTarget || readOffset + size <= writeOffset || writeOffset + size <= readOffset
   */
  copyBufferSubData(
    readTarget: int,
    writeTarget: int,
    readOffset: NonNegativeInteger,
    writeOffset: NonNegativeInteger,
    size: NonNegativeInteger,
  ): void;

  enableVertexAttribArray(index: uint32): void;

  disableVertexAttribArray(index: uint32): void;

  vertexAttrib1f(index: uint32, x: float64): void;

  vertexAttrib2f(index: uint32, x: float64, y: float64): void;

  vertexAttrib3f(index: uint32, x: float64, y: float64, z: float64): void;

  vertexAttrib4f(index: uint32, x: float64, y: float64, z: float64, w: float64): void;

  /**
   * @requires 1 <= size && size <= 4
   * @requires (this.BYTE <= type && type <= this.FLOAT) || type === this.HALF_FLOAT || (size === 4 && (type === this.INT_2_10_10_10_REV || type === this.UNSIGNED_INT_2_10_10_10_REV))
   * @requires stride <= 255
   * @requires (stride % 2 === 0 && offset % 2 === 0) || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires (stride % 4 === 0 && offset % 4 === 0) || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT || type === this.HALF_FLOAT
   */
  vertexAttribPointer(
    index: uint32,
    size: int,
    type: int,
    normalized: boolean,
    stride: NonNegativeInteger,
    offset: NonNegativeInteger,
  ): void;

  /**
   * @requires 1 <= size && size <= 4
   * @requires this.BYTE <= type && type <= this.UNSIGNED_INT
   * @requires stride <= 255
   * @requires (stride % 2 === 0 && offset % 2 === 0) || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires (stride % 4 === 0 && offset % 4 === 0) || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT
   */
  vertexAttribIPointer(
    index: uint32,
    size: int,
    type: int,
    stride: NonNegativeInteger,
    offset: NonNegativeInteger,
  ): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= z && z <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= w && w <= Int32.MAX_VALUE
   */
  vertexAttribI4i(index: uint32, x: int, y: int, z: int, w: int): void;

  vertexAttribI4ui(index: uint32, x: uint32, y: uint32, z: uint32, w: uint32): void;

  vertexAttribDivisor(index: uint32, divisor: uint32): void;

  // Drawing. Offsets into the index buffer are in bytes.

  /** @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT */
  clear(mask: int): void;

  /**
   * @requires buffer === this.DEPTH_STENCIL
   * @requires drawbuffer === 0
   * @requires Int32.MIN_VALUE <= stencil && stencil <= Int32.MAX_VALUE
   */
  clearBufferfi(buffer: int, drawbuffer: int, depth: float64, stencil: int): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   */
  drawArrays(mode: int, first: NonNegativeInteger, count: NonNegativeInteger): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires count <= Int32.MAX_VALUE
   * @requires type === this.UNSIGNED_BYTE || type === this.UNSIGNED_SHORT || type === this.UNSIGNED_INT
   * @requires type !== this.UNSIGNED_SHORT || offset % 2 === 0
   * @requires type !== this.UNSIGNED_INT || offset % 4 === 0
   */
  drawElements(mode: int, count: NonNegativeInteger, type: int, offset: NonNegativeInteger): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   * @requires instanceCount <= Int32.MAX_VALUE
   */
  drawArraysInstanced(
    mode: int,
    first: NonNegativeInteger,
    count: NonNegativeInteger,
    instanceCount: NonNegativeInteger,
  ): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires count <= Int32.MAX_VALUE
   * @requires type === this.UNSIGNED_BYTE || type === this.UNSIGNED_SHORT || type === this.UNSIGNED_INT
   * @requires type !== this.UNSIGNED_SHORT || offset % 2 === 0
   * @requires type !== this.UNSIGNED_INT || offset % 4 === 0
   * @requires instanceCount <= Int32.MAX_VALUE
   */
  drawElementsInstanced(
    mode: int,
    count: NonNegativeInteger,
    type: int,
    offset: NonNegativeInteger,
    instanceCount: NonNegativeInteger,
  ): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires start <= end
   * @requires count <= Int32.MAX_VALUE
   * @requires type === this.UNSIGNED_BYTE || type === this.UNSIGNED_SHORT || type === this.UNSIGNED_INT
   * @requires type !== this.UNSIGNED_SHORT || offset % 2 === 0
   * @requires type !== this.UNSIGNED_INT || offset % 4 === 0
   */
  drawRangeElements(
    mode: int,
    start: uint32,
    end: uint32,
    count: NonNegativeInteger,
    type: int,
    offset: NonNegativeInteger,
  ): void;

  /** @requires primitiveMode === this.POINTS || primitiveMode === this.LINES || primitiveMode === this.TRIANGLES */
  beginTransformFeedback(primitiveMode: int): void;

  /** @requires true */
  endTransformFeedback(): void;

  /** @requires true */
  pauseTransformFeedback(): void;

  /** @requires true */
  resumeTransformFeedback(): void;

  /** @requires target === this.ANY_SAMPLES_PASSED || target === this.ANY_SAMPLES_PASSED_CONSERVATIVE || target === this.TRANSFORM_FEEDBACK_PRIMITIVES_WRITTEN */
  endQuery(target: int): void;

  /** @requires true */
  finish(): void;

  /** @requires true */
  flush(): void;

  // Textures. Size limits of the device and the bound texture are not checked.

  /** @requires target === this.TEXTURE_2D || target === this.TEXTURE_CUBE_MAP || target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY */
  generateMipmap(target: int): void;

  /**
   * @requires target === this.TEXTURE_2D || target === this.TEXTURE_CUBE_MAP || target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY
   * @requires Int32.MIN_VALUE <= param && param <= Int32.MAX_VALUE
   * @requires ((pname === this.TEXTURE_WRAP_S || pname === this.TEXTURE_WRAP_T || pname === this.TEXTURE_WRAP_R) && (param === this.REPEAT || param === this.CLAMP_TO_EDGE || param === this.MIRRORED_REPEAT)) || (pname === this.TEXTURE_MAG_FILTER && (param === this.NEAREST || param === this.LINEAR)) || (pname === this.TEXTURE_MIN_FILTER && (param === this.NEAREST || param === this.LINEAR || (this.NEAREST_MIPMAP_NEAREST <= param && param <= this.LINEAR_MIPMAP_LINEAR))) || (pname === this.TEXTURE_COMPARE_MODE && (param === this.NONE || param === this.COMPARE_REF_TO_TEXTURE)) || (pname === this.TEXTURE_COMPARE_FUNC && this.NEVER <= param && param <= this.ALWAYS) || ((pname === this.TEXTURE_BASE_LEVEL || pname === this.TEXTURE_MAX_LEVEL) && 0 <= param) || pname === this.TEXTURE_MIN_LOD || pname === this.TEXTURE_MAX_LOD
   */
  texParameteri(target: int, pname: int, param: int): void;

  /**
   * Only the two floating-point parameters. Use texParameteri for the others.
   * @requires target === this.TEXTURE_2D || target === this.TEXTURE_CUBE_MAP || target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY
   * @requires pname === this.TEXTURE_MIN_LOD || pname === this.TEXTURE_MAX_LOD
   */
  texParameterf(target: int, pname: int, param: float64): void;

  /**
   * @requires target === this.TEXTURE_2D || (this.TEXTURE_CUBE_MAP_POSITIVE_X <= target && target <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z)
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires internalformat === this.ALPHA || internalformat === this.LUMINANCE || internalformat === this.LUMINANCE_ALPHA || internalformat === this.RGB || internalformat === this.RGBA || internalformat === this.RGBA8 || internalformat === this.RGB5_A1 || internalformat === this.RGBA4 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA8_SNORM || internalformat === this.RGB10_A2 || internalformat === this.RGBA8UI || internalformat === this.RGBA8I || internalformat === this.RGBA16UI || internalformat === this.RGBA16I || internalformat === this.RGBA32UI || internalformat === this.RGBA32I || internalformat === this.RGB10_A2UI || internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.SRGB8 || internalformat === this.RGB8_SNORM || internalformat === this.RGB8UI || internalformat === this.RGB8I || internalformat === this.RGB16UI || internalformat === this.RGB16I || internalformat === this.RGB32UI || internalformat === this.RGB32I || internalformat === this.RG8 || internalformat === this.RG8_SNORM || internalformat === this.RG8UI || internalformat === this.RG8I || internalformat === this.RG16UI || internalformat === this.RG16I || internalformat === this.RG32UI || internalformat === this.RG32I || internalformat === this.R8 || internalformat === this.R8_SNORM || internalformat === this.R8UI || internalformat === this.R8I || internalformat === this.R16UI || internalformat === this.R16I || internalformat === this.R32UI || internalformat === this.R32I
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires target === this.TEXTURE_2D || width === height
   * @requires border === 0
   */
  copyTexImage2D(
    target: int,
    level: int,
    internalformat: int,
    x: int,
    y: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    border: int,
  ): void;

  /**
   * @requires target === this.TEXTURE_2D || (this.TEXTURE_CUBE_MAP_POSITIVE_X <= target && target <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z)
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires 0 <= xoffset && xoffset <= Int32.MAX_VALUE
   * @requires 0 <= yoffset && yoffset <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  copyTexSubImage2D(
    target: int,
    level: int,
    xoffset: int,
    yoffset: int,
    x: int,
    y: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
  ): void;

  /**
   * @requires target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires 0 <= xoffset && xoffset <= Int32.MAX_VALUE
   * @requires 0 <= yoffset && yoffset <= Int32.MAX_VALUE
   * @requires 0 <= zoffset && zoffset <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  copyTexSubImage3D(
    target: int,
    level: int,
    xoffset: int,
    yoffset: int,
    zoffset: int,
    x: int,
    y: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
  ): void;

  /**
   * The last clause bounds levels by floor(log2(max(width, height))) + 1.
   * @requires target === this.TEXTURE_2D || target === this.TEXTURE_CUBE_MAP
   * @requires internalformat === this.RGBA8 || internalformat === this.RGB5_A1 || internalformat === this.RGBA4 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA8_SNORM || internalformat === this.RGB10_A2 || internalformat === this.RGBA16F || internalformat === this.RGBA32F || internalformat === this.RGBA8UI || internalformat === this.RGBA8I || internalformat === this.RGBA16UI || internalformat === this.RGBA16I || internalformat === this.RGBA32UI || internalformat === this.RGBA32I || internalformat === this.RGB10_A2UI || internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.SRGB8 || internalformat === this.RGB8_SNORM || internalformat === this.R11F_G11F_B10F || internalformat === this.RGB9_E5 || internalformat === this.RGB16F || internalformat === this.RGB32F || internalformat === this.RGB8UI || internalformat === this.RGB8I || internalformat === this.RGB16UI || internalformat === this.RGB16I || internalformat === this.RGB32UI || internalformat === this.RGB32I || internalformat === this.RG8 || internalformat === this.RG8_SNORM || internalformat === this.RG16F || internalformat === this.RG32F || internalformat === this.RG8UI || internalformat === this.RG8I || internalformat === this.RG16UI || internalformat === this.RG16I || internalformat === this.RG32UI || internalformat === this.RG32I || internalformat === this.R8 || internalformat === this.R8_SNORM || internalformat === this.R16F || internalformat === this.R32F || internalformat === this.R8UI || internalformat === this.R8I || internalformat === this.R16UI || internalformat === this.R16I || internalformat === this.R32UI || internalformat === this.R32I || internalformat === this.DEPTH_COMPONENT16 || internalformat === this.DEPTH_COMPONENT24 || internalformat === this.DEPTH_COMPONENT32F || internalformat === this.DEPTH24_STENCIL8 || internalformat === this.DEPTH32F_STENCIL8
   * @requires 1 <= levels
   * @requires 1 <= width && width <= Int32.MAX_VALUE
   * @requires 1 <= height && height <= Int32.MAX_VALUE
   * @requires target === this.TEXTURE_2D || width === height
   * @requires levels <= 31 && (levels <= 1 || width >= 2 || height >= 2) && (levels <= 2 || width >= 4 || height >= 4) && (levels <= 3 || width >= 8 || height >= 8) && (levels <= 4 || width >= 16 || height >= 16) && (levels <= 5 || width >= 32 || height >= 32) && (levels <= 6 || width >= 64 || height >= 64) && (levels <= 7 || width >= 128 || height >= 128) && (levels <= 8 || width >= 256 || height >= 256) && (levels <= 9 || width >= 512 || height >= 512) && (levels <= 10 || width >= 1024 || height >= 1024) && (levels <= 11 || width >= 2048 || height >= 2048) && (levels <= 12 || width >= 4096 || height >= 4096) && (levels <= 13 || width >= 8192 || height >= 8192) && (levels <= 14 || width >= 16384 || height >= 16384) && (levels <= 15 || width >= 32768 || height >= 32768) && (levels <= 16 || width >= 65536 || height >= 65536) && (levels <= 17 || width >= 131072 || height >= 131072) && (levels <= 18 || width >= 262144 || height >= 262144) && (levels <= 19 || width >= 524288 || height >= 524288) && (levels <= 20 || width >= 1048576 || height >= 1048576) && (levels <= 21 || width >= 2097152 || height >= 2097152) && (levels <= 22 || width >= 4194304 || height >= 4194304) && (levels <= 23 || width >= 8388608 || height >= 8388608) && (levels <= 24 || width >= 16777216 || height >= 16777216) && (levels <= 25 || width >= 33554432 || height >= 33554432) && (levels <= 26 || width >= 67108864 || height >= 67108864) && (levels <= 27 || width >= 134217728 || height >= 134217728) && (levels <= 28 || width >= 268435456 || height >= 268435456) && (levels <= 29 || width >= 536870912 || height >= 536870912) && (levels <= 30 || width >= 1073741824 || height >= 1073741824)
   */
  texStorage2D(target: int, levels: int, internalformat: int, width: int, height: int): void;

  /**
   * Only a TEXTURE_3D counts depth towards its number of levels.
   * @requires target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY
   * @requires internalformat === this.RGBA8 || internalformat === this.RGB5_A1 || internalformat === this.RGBA4 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA8_SNORM || internalformat === this.RGB10_A2 || internalformat === this.RGBA16F || internalformat === this.RGBA32F || internalformat === this.RGBA8UI || internalformat === this.RGBA8I || internalformat === this.RGBA16UI || internalformat === this.RGBA16I || internalformat === this.RGBA32UI || internalformat === this.RGBA32I || internalformat === this.RGB10_A2UI || internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.SRGB8 || internalformat === this.RGB8_SNORM || internalformat === this.R11F_G11F_B10F || internalformat === this.RGB9_E5 || internalformat === this.RGB16F || internalformat === this.RGB32F || internalformat === this.RGB8UI || internalformat === this.RGB8I || internalformat === this.RGB16UI || internalformat === this.RGB16I || internalformat === this.RGB32UI || internalformat === this.RGB32I || internalformat === this.RG8 || internalformat === this.RG8_SNORM || internalformat === this.RG16F || internalformat === this.RG32F || internalformat === this.RG8UI || internalformat === this.RG8I || internalformat === this.RG16UI || internalformat === this.RG16I || internalformat === this.RG32UI || internalformat === this.RG32I || internalformat === this.R8 || internalformat === this.R8_SNORM || internalformat === this.R16F || internalformat === this.R32F || internalformat === this.R8UI || internalformat === this.R8I || internalformat === this.R16UI || internalformat === this.R16I || internalformat === this.R32UI || internalformat === this.R32I || (target === this.TEXTURE_2D_ARRAY && (internalformat === this.DEPTH_COMPONENT16 || internalformat === this.DEPTH_COMPONENT24 || internalformat === this.DEPTH_COMPONENT32F || internalformat === this.DEPTH24_STENCIL8 || internalformat === this.DEPTH32F_STENCIL8))
   * @requires 1 <= levels
   * @requires 1 <= width && width <= Int32.MAX_VALUE
   * @requires 1 <= height && height <= Int32.MAX_VALUE
   * @requires 1 <= depth && depth <= Int32.MAX_VALUE
   * @requires levels <= 31 && (levels <= 1 || width >= 2 || height >= 2 || (target === this.TEXTURE_3D && depth >= 2)) && (levels <= 2 || width >= 4 || height >= 4 || (target === this.TEXTURE_3D && depth >= 4)) && (levels <= 3 || width >= 8 || height >= 8 || (target === this.TEXTURE_3D && depth >= 8)) && (levels <= 4 || width >= 16 || height >= 16 || (target === this.TEXTURE_3D && depth >= 16)) && (levels <= 5 || width >= 32 || height >= 32 || (target === this.TEXTURE_3D && depth >= 32)) && (levels <= 6 || width >= 64 || height >= 64 || (target === this.TEXTURE_3D && depth >= 64)) && (levels <= 7 || width >= 128 || height >= 128 || (target === this.TEXTURE_3D && depth >= 128)) && (levels <= 8 || width >= 256 || height >= 256 || (target === this.TEXTURE_3D && depth >= 256)) && (levels <= 9 || width >= 512 || height >= 512 || (target === this.TEXTURE_3D && depth >= 512)) && (levels <= 10 || width >= 1024 || height >= 1024 || (target === this.TEXTURE_3D && depth >= 1024)) && (levels <= 11 || width >= 2048 || height >= 2048 || (target === this.TEXTURE_3D && depth >= 2048)) && (levels <= 12 || width >= 4096 || height >= 4096 || (target === this.TEXTURE_3D && depth >= 4096)) && (levels <= 13 || width >= 8192 || height >= 8192 || (target === this.TEXTURE_3D && depth >= 8192)) && (levels <= 14 || width >= 16384 || height >= 16384 || (target === this.TEXTURE_3D && depth >= 16384)) && (levels <= 15 || width >= 32768 || height >= 32768 || (target === this.TEXTURE_3D && depth >= 32768)) && (levels <= 16 || width >= 65536 || height >= 65536 || (target === this.TEXTURE_3D && depth >= 65536)) && (levels <= 17 || width >= 131072 || height >= 131072 || (target === this.TEXTURE_3D && depth >= 131072)) && (levels <= 18 || width >= 262144 || height >= 262144 || (target === this.TEXTURE_3D && depth >= 262144)) && (levels <= 19 || width >= 524288 || height >= 524288 || (target === this.TEXTURE_3D && depth >= 524288)) && (levels <= 20 || width >= 1048576 || height >= 1048576 || (target === this.TEXTURE_3D && depth >= 1048576)) && (levels <= 21 || width >= 2097152 || height >= 2097152 || (target === this.TEXTURE_3D && depth >= 2097152)) && (levels <= 22 || width >= 4194304 || height >= 4194304 || (target === this.TEXTURE_3D && depth >= 4194304)) && (levels <= 23 || width >= 8388608 || height >= 8388608 || (target === this.TEXTURE_3D && depth >= 8388608)) && (levels <= 24 || width >= 16777216 || height >= 16777216 || (target === this.TEXTURE_3D && depth >= 16777216)) && (levels <= 25 || width >= 33554432 || height >= 33554432 || (target === this.TEXTURE_3D && depth >= 33554432)) && (levels <= 26 || width >= 67108864 || height >= 67108864 || (target === this.TEXTURE_3D && depth >= 67108864)) && (levels <= 27 || width >= 134217728 || height >= 134217728 || (target === this.TEXTURE_3D && depth >= 134217728)) && (levels <= 28 || width >= 268435456 || height >= 268435456 || (target === this.TEXTURE_3D && depth >= 268435456)) && (levels <= 29 || width >= 536870912 || height >= 536870912 || (target === this.TEXTURE_3D && depth >= 536870912)) && (levels <= 30 || width >= 1073741824 || height >= 1073741824 || (target === this.TEXTURE_3D && depth >= 1073741824))
   */
  texStorage3D(target: int, levels: int, internalformat: int, width: int, height: int, depth: int): void;

  /**
   * Only the overload that reads from the bound PIXEL_UNPACK_BUFFER at a byte offset.
   * @requires target === this.TEXTURE_2D || (this.TEXTURE_CUBE_MAP_POSITIVE_X <= target && target <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z)
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires target === this.TEXTURE_2D || width === height
   * @requires border === 0
   * @requires (format === this.RGBA && ((type === this.UNSIGNED_BYTE && (internalformat === this.RGBA8 || internalformat === this.RGB5_A1 || internalformat === this.RGBA4 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA)) || (type === this.BYTE && internalformat === this.RGBA8_SNORM) || (type === this.UNSIGNED_SHORT_4_4_4_4 && (internalformat === this.RGBA4 || internalformat === this.RGBA)) || (type === this.UNSIGNED_SHORT_5_5_5_1 && (internalformat === this.RGB5_A1 || internalformat === this.RGBA)) || (type === this.UNSIGNED_INT_2_10_10_10_REV && (internalformat === this.RGB10_A2 || internalformat === this.RGB5_A1)) || (type === this.HALF_FLOAT && internalformat === this.RGBA16F) || (type === this.FLOAT && (internalformat === this.RGBA32F || internalformat === this.RGBA16F)))) || (format === this.RGBA_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.RGBA8UI) || (type === this.BYTE && internalformat === this.RGBA8I) || (type === this.UNSIGNED_SHORT && internalformat === this.RGBA16UI) || (type === this.SHORT && internalformat === this.RGBA16I) || (type === this.UNSIGNED_INT && internalformat === this.RGBA32UI) || (type === this.INT && internalformat === this.RGBA32I) || (type === this.UNSIGNED_INT_2_10_10_10_REV && internalformat === this.RGB10_A2UI))) || (format === this.RGB && ((type === this.UNSIGNED_BYTE && (internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.SRGB8 || internalformat === this.RGB)) || (type === this.BYTE && internalformat === this.RGB8_SNORM) || (type === this.UNSIGNED_SHORT_5_6_5 && (internalformat === this.RGB565 || internalformat === this.RGB)) || (type === this.UNSIGNED_INT_10F_11F_11F_REV && internalformat === this.R11F_G11F_B10F) || (type === this.UNSIGNED_INT_5_9_9_9_REV && internalformat === this.RGB9_E5) || (type === this.HALF_FLOAT && (internalformat === this.RGB16F || internalformat === this.R11F_G11F_B10F || internalformat === this.RGB9_E5)) || (type === this.FLOAT && (internalformat === this.RGB32F || internalformat === this.RGB16F || internalformat === this.R11F_G11F_B10F || internalformat === this.RGB9_E5)))) || (format === this.RGB_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.RGB8UI) || (type === this.BYTE && internalformat === this.RGB8I) || (type === this.UNSIGNED_SHORT && internalformat === this.RGB16UI) || (type === this.SHORT && internalformat === this.RGB16I) || (type === this.UNSIGNED_INT && internalformat === this.RGB32UI) || (type === this.INT && internalformat === this.RGB32I))) || (format === this.RG && ((type === this.UNSIGNED_BYTE && internalformat === this.RG8) || (type === this.BYTE && internalformat === this.RG8_SNORM) || (type === this.HALF_FLOAT && internalformat === this.RG16F) || (type === this.FLOAT && (internalformat === this.RG32F || internalformat === this.RG16F)))) || (format === this.RG_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.RG8UI) || (type === this.BYTE && internalformat === this.RG8I) || (type === this.UNSIGNED_SHORT && internalformat === this.RG16UI) || (type === this.SHORT && internalformat === this.RG16I) || (type === this.UNSIGNED_INT && internalformat === this.RG32UI) || (type === this.INT && internalformat === this.RG32I))) || (format === this.RED && ((type === this.UNSIGNED_BYTE && internalformat === this.R8) || (type === this.BYTE && internalformat === this.R8_SNORM) || (type === this.HALF_FLOAT && internalformat === this.R16F) || (type === this.FLOAT && (internalformat === this.R32F || internalformat === this.R16F)))) || (format === this.RED_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.R8UI) || (type === this.BYTE && internalformat === this.R8I) || (type === this.UNSIGNED_SHORT && internalformat === this.R16UI) || (type === this.SHORT && internalformat === this.R16I) || (type === this.UNSIGNED_INT && internalformat === this.R32UI) || (type === this.INT && internalformat === this.R32I))) || (format === this.LUMINANCE_ALPHA && ((type === this.UNSIGNED_BYTE && internalformat === this.LUMINANCE_ALPHA))) || (format === this.LUMINANCE && ((type === this.UNSIGNED_BYTE && internalformat === this.LUMINANCE))) || (format === this.ALPHA && ((type === this.UNSIGNED_BYTE && internalformat === this.ALPHA))) || (format === this.DEPTH_COMPONENT && ((type === this.UNSIGNED_SHORT && internalformat === this.DEPTH_COMPONENT16) || (type === this.UNSIGNED_INT && (internalformat === this.DEPTH_COMPONENT24 || internalformat === this.DEPTH_COMPONENT16)) || (type === this.FLOAT && internalformat === this.DEPTH_COMPONENT32F))) || (format === this.DEPTH_STENCIL && ((type === this.UNSIGNED_INT_24_8 && internalformat === this.DEPTH24_STENCIL8) || (type === this.FLOAT_32_UNSIGNED_INT_24_8_REV && internalformat === this.DEPTH32F_STENCIL8)))
   * @requires offset % 2 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires offset % 4 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT || type === this.HALF_FLOAT || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_SHORT_5_6_5
   */
  texImage2D(
    target: int,
    level: int,
    internalformat: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    border: int,
    format: int,
    type: int,
    offset: NonNegativeInteger,
  ): void;

  /**
   * Only the overload that reads from the bound PIXEL_UNPACK_BUFFER at a byte offset.
   * @requires target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires depth <= Int32.MAX_VALUE
   * @requires border === 0
   * @requires (format === this.RGBA && ((type === this.UNSIGNED_BYTE && (internalformat === this.RGBA8 || internalformat === this.RGB5_A1 || internalformat === this.RGBA4 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA)) || (type === this.BYTE && internalformat === this.RGBA8_SNORM) || (type === this.UNSIGNED_SHORT_4_4_4_4 && (internalformat === this.RGBA4 || internalformat === this.RGBA)) || (type === this.UNSIGNED_SHORT_5_5_5_1 && (internalformat === this.RGB5_A1 || internalformat === this.RGBA)) || (type === this.UNSIGNED_INT_2_10_10_10_REV && (internalformat === this.RGB10_A2 || internalformat === this.RGB5_A1)) || (type === this.HALF_FLOAT && internalformat === this.RGBA16F) || (type === this.FLOAT && (internalformat === this.RGBA32F || internalformat === this.RGBA16F)))) || (format === this.RGBA_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.RGBA8UI) || (type === this.BYTE && internalformat === this.RGBA8I) || (type === this.UNSIGNED_SHORT && internalformat === this.RGBA16UI) || (type === this.SHORT && internalformat === this.RGBA16I) || (type === this.UNSIGNED_INT && internalformat === this.RGBA32UI) || (type === this.INT && internalformat === this.RGBA32I) || (type === this.UNSIGNED_INT_2_10_10_10_REV && internalformat === this.RGB10_A2UI))) || (format === this.RGB && ((type === this.UNSIGNED_BYTE && (internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.SRGB8 || internalformat === this.RGB)) || (type === this.BYTE && internalformat === this.RGB8_SNORM) || (type === this.UNSIGNED_SHORT_5_6_5 && (internalformat === this.RGB565 || internalformat === this.RGB)) || (type === this.UNSIGNED_INT_10F_11F_11F_REV && internalformat === this.R11F_G11F_B10F) || (type === this.UNSIGNED_INT_5_9_9_9_REV && internalformat === this.RGB9_E5) || (type === this.HALF_FLOAT && (internalformat === this.RGB16F || internalformat === this.R11F_G11F_B10F || internalformat === this.RGB9_E5)) || (type === this.FLOAT && (internalformat === this.RGB32F || internalformat === this.RGB16F || internalformat === this.R11F_G11F_B10F || internalformat === this.RGB9_E5)))) || (format === this.RGB_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.RGB8UI) || (type === this.BYTE && internalformat === this.RGB8I) || (type === this.UNSIGNED_SHORT && internalformat === this.RGB16UI) || (type === this.SHORT && internalformat === this.RGB16I) || (type === this.UNSIGNED_INT && internalformat === this.RGB32UI) || (type === this.INT && internalformat === this.RGB32I))) || (format === this.RG && ((type === this.UNSIGNED_BYTE && internalformat === this.RG8) || (type === this.BYTE && internalformat === this.RG8_SNORM) || (type === this.HALF_FLOAT && internalformat === this.RG16F) || (type === this.FLOAT && (internalformat === this.RG32F || internalformat === this.RG16F)))) || (format === this.RG_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.RG8UI) || (type === this.BYTE && internalformat === this.RG8I) || (type === this.UNSIGNED_SHORT && internalformat === this.RG16UI) || (type === this.SHORT && internalformat === this.RG16I) || (type === this.UNSIGNED_INT && internalformat === this.RG32UI) || (type === this.INT && internalformat === this.RG32I))) || (format === this.RED && ((type === this.UNSIGNED_BYTE && internalformat === this.R8) || (type === this.BYTE && internalformat === this.R8_SNORM) || (type === this.HALF_FLOAT && internalformat === this.R16F) || (type === this.FLOAT && (internalformat === this.R32F || internalformat === this.R16F)))) || (format === this.RED_INTEGER && ((type === this.UNSIGNED_BYTE && internalformat === this.R8UI) || (type === this.BYTE && internalformat === this.R8I) || (type === this.UNSIGNED_SHORT && internalformat === this.R16UI) || (type === this.SHORT && internalformat === this.R16I) || (type === this.UNSIGNED_INT && internalformat === this.R32UI) || (type === this.INT && internalformat === this.R32I))) || (format === this.LUMINANCE_ALPHA && ((type === this.UNSIGNED_BYTE && internalformat === this.LUMINANCE_ALPHA))) || (format === this.LUMINANCE && ((type === this.UNSIGNED_BYTE && internalformat === this.LUMINANCE))) || (format === this.ALPHA && ((type === this.UNSIGNED_BYTE && internalformat === this.ALPHA))) || (format === this.DEPTH_COMPONENT && ((type === this.UNSIGNED_SHORT && internalformat === this.DEPTH_COMPONENT16) || (type === this.UNSIGNED_INT && (internalformat === this.DEPTH_COMPONENT24 || internalformat === this.DEPTH_COMPONENT16)) || (type === this.FLOAT && internalformat === this.DEPTH_COMPONENT32F))) || (format === this.DEPTH_STENCIL && ((type === this.UNSIGNED_INT_24_8 && internalformat === this.DEPTH24_STENCIL8) || (type === this.FLOAT_32_UNSIGNED_INT_24_8_REV && internalformat === this.DEPTH32F_STENCIL8)))
   * @requires target === this.TEXTURE_2D_ARRAY || (format !== this.DEPTH_COMPONENT && format !== this.DEPTH_STENCIL)
   * @requires offset % 2 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires offset % 4 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT || type === this.HALF_FLOAT || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_SHORT_5_6_5
   */
  texImage3D(
    target: int,
    level: int,
    internalformat: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    depth: NonNegativeInteger,
    border: int,
    format: int,
    type: int,
    offset: NonNegativeInteger,
  ): void;

  /**
   * Only the overload that reads from the bound PIXEL_UNPACK_BUFFER at a byte offset.
   * @requires target === this.TEXTURE_2D || (this.TEXTURE_CUBE_MAP_POSITIVE_X <= target && target <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z)
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires 0 <= xoffset && xoffset <= Int32.MAX_VALUE
   * @requires 0 <= yoffset && yoffset <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires (format === this.RGBA && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_INT_2_10_10_10_REV || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RGBA_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT || type === this.UNSIGNED_INT_2_10_10_10_REV)) || (format === this.RGB && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT_5_6_5 || type === this.UNSIGNED_INT_10F_11F_11F_REV || type === this.UNSIGNED_INT_5_9_9_9_REV || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RGB_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.RG && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RG_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.RED && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RED_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.LUMINANCE_ALPHA && (type === this.UNSIGNED_BYTE)) || (format === this.LUMINANCE && (type === this.UNSIGNED_BYTE)) || (format === this.ALPHA && (type === this.UNSIGNED_BYTE)) || (format === this.DEPTH_COMPONENT && (type === this.UNSIGNED_SHORT || type === this.UNSIGNED_INT || type === this.FLOAT)) || (format === this.DEPTH_STENCIL && (type === this.UNSIGNED_INT_24_8 || type === this.FLOAT_32_UNSIGNED_INT_24_8_REV))
   * @requires offset % 2 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires offset % 4 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT || type === this.HALF_FLOAT || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_SHORT_5_6_5
   */
  texSubImage2D(
    target: int,
    level: int,
    xoffset: int,
    yoffset: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    format: int,
    type: int,
    offset: NonNegativeInteger,
  ): void;

  /**
   * Only the overload that reads from the bound PIXEL_UNPACK_BUFFER at a byte offset.
   * @requires target === this.TEXTURE_3D || target === this.TEXTURE_2D_ARRAY
   * @requires 0 <= level && level <= Int32.MAX_VALUE
   * @requires 0 <= xoffset && xoffset <= Int32.MAX_VALUE
   * @requires 0 <= yoffset && yoffset <= Int32.MAX_VALUE
   * @requires 0 <= zoffset && zoffset <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires depth <= Int32.MAX_VALUE
   * @requires (format === this.RGBA && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_INT_2_10_10_10_REV || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RGBA_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT || type === this.UNSIGNED_INT_2_10_10_10_REV)) || (format === this.RGB && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT_5_6_5 || type === this.UNSIGNED_INT_10F_11F_11F_REV || type === this.UNSIGNED_INT_5_9_9_9_REV || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RGB_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.RG && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RG_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.RED && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RED_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.LUMINANCE_ALPHA && (type === this.UNSIGNED_BYTE)) || (format === this.LUMINANCE && (type === this.UNSIGNED_BYTE)) || (format === this.ALPHA && (type === this.UNSIGNED_BYTE)) || (format === this.DEPTH_COMPONENT && (type === this.UNSIGNED_SHORT || type === this.UNSIGNED_INT || type === this.FLOAT)) || (format === this.DEPTH_STENCIL && (type === this.UNSIGNED_INT_24_8 || type === this.FLOAT_32_UNSIGNED_INT_24_8_REV))
   * @requires target === this.TEXTURE_2D_ARRAY || (format !== this.DEPTH_COMPONENT && format !== this.DEPTH_STENCIL)
   * @requires offset % 2 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires offset % 4 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT || type === this.HALF_FLOAT || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_SHORT_5_6_5
   */
  texSubImage3D(
    target: int,
    level: int,
    xoffset: int,
    yoffset: int,
    zoffset: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    depth: NonNegativeInteger,
    format: int,
    type: int,
    offset: NonNegativeInteger,
  ): void;

  // Framebuffers and renderbuffers. MAX_RENDERBUFFER_SIZE and MAX_SAMPLES are not checked.

  /**
   * Zero means the call failed. 38451 is FRAMEBUFFER_INCOMPLETE_VIEW_TARGETS_OVR from OVR_multiview2.
   * @requires target === this.FRAMEBUFFER || target === this.READ_FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER
   * @ensures result === 0 || result === this.FRAMEBUFFER_COMPLETE || result === this.FRAMEBUFFER_INCOMPLETE_ATTACHMENT || result === this.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT || result === this.FRAMEBUFFER_INCOMPLETE_DIMENSIONS || result === this.FRAMEBUFFER_UNSUPPORTED || result === this.FRAMEBUFFER_INCOMPLETE_MULTISAMPLE || result === 38451
   */
  checkFramebufferStatus(target: int): uint32;

  /**
   * @requires target === this.RENDERBUFFER
   * @requires internalformat === this.R8 || internalformat === this.RG8 || internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.RGBA4 || internalformat === this.RGB5_A1 || internalformat === this.RGBA8 || internalformat === this.RGB10_A2 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA8UI || internalformat === this.RGBA8I || internalformat === this.RGBA16UI || internalformat === this.RGBA16I || internalformat === this.RGBA32UI || internalformat === this.RGBA32I || internalformat === this.RGB10_A2UI || internalformat === this.RG8UI || internalformat === this.RG8I || internalformat === this.RG16UI || internalformat === this.RG16I || internalformat === this.RG32UI || internalformat === this.RG32I || internalformat === this.R8UI || internalformat === this.R8I || internalformat === this.R16UI || internalformat === this.R16I || internalformat === this.R32UI || internalformat === this.R32I || internalformat === this.DEPTH_COMPONENT16 || internalformat === this.DEPTH_COMPONENT24 || internalformat === this.DEPTH_COMPONENT32F || internalformat === this.DEPTH24_STENCIL8 || internalformat === this.DEPTH32F_STENCIL8 || internalformat === this.STENCIL_INDEX8 || internalformat === this.DEPTH_STENCIL
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  renderbufferStorage(target: int, internalformat: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires target === this.RENDERBUFFER
   * @requires samples <= Int32.MAX_VALUE
   * @requires internalformat === this.R8 || internalformat === this.RG8 || internalformat === this.RGB8 || internalformat === this.RGB565 || internalformat === this.RGBA4 || internalformat === this.RGB5_A1 || internalformat === this.RGBA8 || internalformat === this.RGB10_A2 || internalformat === this.SRGB8_ALPHA8 || internalformat === this.RGBA8UI || internalformat === this.RGBA8I || internalformat === this.RGBA16UI || internalformat === this.RGBA16I || internalformat === this.RGBA32UI || internalformat === this.RGBA32I || internalformat === this.RGB10_A2UI || internalformat === this.RG8UI || internalformat === this.RG8I || internalformat === this.RG16UI || internalformat === this.RG16I || internalformat === this.RG32UI || internalformat === this.RG32I || internalformat === this.R8UI || internalformat === this.R8I || internalformat === this.R16UI || internalformat === this.R16I || internalformat === this.R32UI || internalformat === this.R32I || internalformat === this.DEPTH_COMPONENT16 || internalformat === this.DEPTH_COMPONENT24 || internalformat === this.DEPTH_COMPONENT32F || internalformat === this.DEPTH24_STENCIL8 || internalformat === this.DEPTH32F_STENCIL8 || internalformat === this.STENCIL_INDEX8 || internalformat === this.DEPTH_STENCIL
   * @requires samples === 0 || (internalformat !== this.DEPTH_STENCIL && internalformat !== this.RGBA8UI && internalformat !== this.RGBA8I && internalformat !== this.RGBA16UI && internalformat !== this.RGBA16I && internalformat !== this.RGBA32UI && internalformat !== this.RGBA32I && internalformat !== this.RGB10_A2UI && internalformat !== this.RG8UI && internalformat !== this.RG8I && internalformat !== this.RG16UI && internalformat !== this.RG16I && internalformat !== this.RG32UI && internalformat !== this.RG32I && internalformat !== this.R8UI && internalformat !== this.R8I && internalformat !== this.R16UI && internalformat !== this.R16I && internalformat !== this.R32UI && internalformat !== this.R32I)
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  renderbufferStorageMultisample(
    target: int,
    samples: NonNegativeInteger,
    internalformat: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
  ): void;

  /**
   * @requires Int32.MIN_VALUE <= srcX0 && srcX0 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= srcY0 && srcY0 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= srcX1 && srcX1 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= srcY1 && srcY1 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= dstX0 && dstX0 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= dstY0 && dstY0 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= dstX1 && dstX1 <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= dstY1 && dstY1 <= Int32.MAX_VALUE
   * @requires -Int32.MAX_VALUE <= srcX1 - srcX0 && srcX1 - srcX0 <= Int32.MAX_VALUE
   * @requires -Int32.MAX_VALUE <= srcY1 - srcY0 && srcY1 - srcY0 <= Int32.MAX_VALUE
   * @requires -Int32.MAX_VALUE <= dstX1 - dstX0 && dstX1 - dstX0 <= Int32.MAX_VALUE
   * @requires -Int32.MAX_VALUE <= dstY1 - dstY0 && dstY1 - dstY0 <= Int32.MAX_VALUE
   * @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT
   * @requires filter === this.NEAREST || (filter === this.LINEAR && (mask === 0 || mask === this.COLOR_BUFFER_BIT))
   */
  blitFramebuffer(
    srcX0: int,
    srcY0: int,
    srcX1: int,
    srcY1: int,
    dstX0: int,
    dstY0: int,
    dstX1: int,
    dstY1: int,
    mask: int,
    filter: int,
  ): void;

  /** @requires src === this.BACK || src === this.NONE || (this.COLOR_ATTACHMENT0 <= src && src <= this.COLOR_ATTACHMENT0 + 15) */
  readBuffer(src: int): void;

  /**
   * Only the overload that writes to the bound PIXEL_PACK_BUFFER at a byte offset. The read buffer decides which of these format and type pairs it accepts, which is not checked.
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   * @requires (format === this.RGBA && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_INT_2_10_10_10_REV || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RGBA_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT || type === this.UNSIGNED_INT_2_10_10_10_REV)) || (format === this.RGB && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT_5_6_5 || type === this.UNSIGNED_INT_10F_11F_11F_REV || type === this.UNSIGNED_INT_5_9_9_9_REV || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RGB_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.RG && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RG_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT)) || (format === this.RED && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.HALF_FLOAT || type === this.FLOAT)) || (format === this.RED_INTEGER && (type === this.UNSIGNED_BYTE || type === this.BYTE || type === this.UNSIGNED_SHORT || type === this.SHORT || type === this.UNSIGNED_INT || type === this.INT))
   * @requires offset % 2 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE
   * @requires offset % 4 === 0 || type === this.BYTE || type === this.UNSIGNED_BYTE || type === this.SHORT || type === this.UNSIGNED_SHORT || type === this.HALF_FLOAT || type === this.UNSIGNED_SHORT_4_4_4_4 || type === this.UNSIGNED_SHORT_5_5_5_1 || type === this.UNSIGNED_SHORT_5_6_5
   */
  readPixels(
    x: int,
    y: int,
    width: NonNegativeInteger,
    height: NonNegativeInteger,
    format: int,
    type: int,
    offset: NonNegativeInteger,
  ): void;

  // Errors and context loss. Each call can return a different result.

  /** @ensures result === this.NO_ERROR || result === this.INVALID_ENUM || result === this.INVALID_VALUE || result === this.INVALID_OPERATION || result === this.OUT_OF_MEMORY || result === this.INVALID_FRAMEBUFFER_OPERATION || result === this.CONTEXT_LOST_WEBGL */
  getError(): uint32;

  /** @requires true */
  isContextLost(): boolean;
}

interface WebGLActiveInfo {
  /** @range 0 Int32.MAX_VALUE */
  readonly size: uint32;
  readonly type: uint32;
  readonly name: string;
}

interface WebGLShaderPrecisionFormat {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly rangeMin: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly rangeMax: int;
  /** @range 0 Int32.MAX_VALUE */
  readonly precision: uint32;
}
