// Extension objects from getExtension. Values follow the Web IDL in the WebGL extension registry:
// https://registry.khronos.org/webgl/extensions/

interface EXT_blend_minmax {
  /** @range 32775 32775 */
  readonly MIN_EXT: uint32;
  /** @range 32776 32776 */
  readonly MAX_EXT: uint32;
}

interface EXT_texture_filter_anisotropic {
  /** @range 34046 34046 */
  readonly TEXTURE_MAX_ANISOTROPY_EXT: uint32;
  /** @range 34047 34047 */
  readonly MAX_TEXTURE_MAX_ANISOTROPY_EXT: uint32;
}

interface EXT_texture_norm16 {
  /** @range 33322 33322 */
  readonly R16_EXT: uint32;
  /** @range 33324 33324 */
  readonly RG16_EXT: uint32;
  /** @range 32852 32852 */
  readonly RGB16_EXT: uint32;
  /** @range 32859 32859 */
  readonly RGBA16_EXT: uint32;
  /** @range 36760 36760 */
  readonly R16_SNORM_EXT: uint32;
  /** @range 36761 36761 */
  readonly RG16_SNORM_EXT: uint32;
  /** @range 36762 36762 */
  readonly RGB16_SNORM_EXT: uint32;
  /** @range 36763 36763 */
  readonly RGBA16_SNORM_EXT: uint32;
}

interface OES_texture_half_float {
  /** @range 36193 36193 */
  readonly HALF_FLOAT_OES: uint32;
}

interface EXT_texture_compression_bptc {
  /** @range 36492 36492 */
  readonly COMPRESSED_RGBA_BPTC_UNORM_EXT: uint32;
  /** @range 36493 36493 */
  readonly COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT: uint32;
  /** @range 36494 36494 */
  readonly COMPRESSED_RGB_BPTC_SIGNED_FLOAT_EXT: uint32;
  /** @range 36495 36495 */
  readonly COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT: uint32;
}

interface EXT_texture_compression_rgtc {
  /** @range 36283 36283 */
  readonly COMPRESSED_RED_RGTC1_EXT: uint32;
  /** @range 36284 36284 */
  readonly COMPRESSED_SIGNED_RED_RGTC1_EXT: uint32;
  /** @range 36285 36285 */
  readonly COMPRESSED_RED_GREEN_RGTC2_EXT: uint32;
  /** @range 36286 36286 */
  readonly COMPRESSED_SIGNED_RED_GREEN_RGTC2_EXT: uint32;
}

interface WEBGL_compressed_texture_astc {
  /** @range 37808 37808 */
  readonly COMPRESSED_RGBA_ASTC_4x4_KHR: uint32;
  /** @range 37809 37809 */
  readonly COMPRESSED_RGBA_ASTC_5x4_KHR: uint32;
  /** @range 37810 37810 */
  readonly COMPRESSED_RGBA_ASTC_5x5_KHR: uint32;
  /** @range 37811 37811 */
  readonly COMPRESSED_RGBA_ASTC_6x5_KHR: uint32;
  /** @range 37812 37812 */
  readonly COMPRESSED_RGBA_ASTC_6x6_KHR: uint32;
  /** @range 37813 37813 */
  readonly COMPRESSED_RGBA_ASTC_8x5_KHR: uint32;
  /** @range 37814 37814 */
  readonly COMPRESSED_RGBA_ASTC_8x6_KHR: uint32;
  /** @range 37815 37815 */
  readonly COMPRESSED_RGBA_ASTC_8x8_KHR: uint32;
  /** @range 37816 37816 */
  readonly COMPRESSED_RGBA_ASTC_10x5_KHR: uint32;
  /** @range 37817 37817 */
  readonly COMPRESSED_RGBA_ASTC_10x6_KHR: uint32;
  /** @range 37818 37818 */
  readonly COMPRESSED_RGBA_ASTC_10x8_KHR: uint32;
  /** @range 37819 37819 */
  readonly COMPRESSED_RGBA_ASTC_10x10_KHR: uint32;
  /** @range 37820 37820 */
  readonly COMPRESSED_RGBA_ASTC_12x10_KHR: uint32;
  /** @range 37821 37821 */
  readonly COMPRESSED_RGBA_ASTC_12x12_KHR: uint32;
  /** @range 37840 37840 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR: uint32;
  /** @range 37841 37841 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_5x4_KHR: uint32;
  /** @range 37842 37842 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_5x5_KHR: uint32;
  /** @range 37843 37843 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_6x5_KHR: uint32;
  /** @range 37844 37844 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_6x6_KHR: uint32;
  /** @range 37845 37845 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_8x5_KHR: uint32;
  /** @range 37846 37846 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_8x6_KHR: uint32;
  /** @range 37847 37847 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_8x8_KHR: uint32;
  /** @range 37848 37848 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_10x5_KHR: uint32;
  /** @range 37849 37849 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_10x6_KHR: uint32;
  /** @range 37850 37850 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_10x8_KHR: uint32;
  /** @range 37851 37851 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_10x10_KHR: uint32;
  /** @range 37852 37852 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_12x10_KHR: uint32;
  /** @range 37853 37853 */
  readonly COMPRESSED_SRGB8_ALPHA8_ASTC_12x12_KHR: uint32;
}

interface WEBGL_compressed_texture_etc {
  /** @range 37488 37488 */
  readonly COMPRESSED_R11_EAC: uint32;
  /** @range 37489 37489 */
  readonly COMPRESSED_SIGNED_R11_EAC: uint32;
  /** @range 37490 37490 */
  readonly COMPRESSED_RG11_EAC: uint32;
  /** @range 37491 37491 */
  readonly COMPRESSED_SIGNED_RG11_EAC: uint32;
  /** @range 37492 37492 */
  readonly COMPRESSED_RGB8_ETC2: uint32;
  /** @range 37493 37493 */
  readonly COMPRESSED_SRGB8_ETC2: uint32;
  /** @range 37494 37494 */
  readonly COMPRESSED_RGB8_PUNCHTHROUGH_ALPHA1_ETC2: uint32;
  /** @range 37495 37495 */
  readonly COMPRESSED_SRGB8_PUNCHTHROUGH_ALPHA1_ETC2: uint32;
  /** @range 37496 37496 */
  readonly COMPRESSED_RGBA8_ETC2_EAC: uint32;
  /** @range 37497 37497 */
  readonly COMPRESSED_SRGB8_ALPHA8_ETC2_EAC: uint32;
}

interface WEBGL_compressed_texture_pvrtc {
  /** @range 35840 35840 */
  readonly COMPRESSED_RGB_PVRTC_4BPPV1_IMG: uint32;
  /** @range 35841 35841 */
  readonly COMPRESSED_RGB_PVRTC_2BPPV1_IMG: uint32;
  /** @range 35842 35842 */
  readonly COMPRESSED_RGBA_PVRTC_4BPPV1_IMG: uint32;
  /** @range 35843 35843 */
  readonly COMPRESSED_RGBA_PVRTC_2BPPV1_IMG: uint32;
}

interface WEBGL_compressed_texture_s3tc {
  /** @range 33776 33776 */
  readonly COMPRESSED_RGB_S3TC_DXT1_EXT: uint32;
  /** @range 33777 33777 */
  readonly COMPRESSED_RGBA_S3TC_DXT1_EXT: uint32;
  /** @range 33778 33778 */
  readonly COMPRESSED_RGBA_S3TC_DXT3_EXT: uint32;
  /** @range 33779 33779 */
  readonly COMPRESSED_RGBA_S3TC_DXT5_EXT: uint32;
}

interface WEBGL_compressed_texture_s3tc_srgb {
  /** @range 35916 35916 */
  readonly COMPRESSED_SRGB_S3TC_DXT1_EXT: uint32;
  /** @range 35917 35917 */
  readonly COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT: uint32;
  /** @range 35918 35918 */
  readonly COMPRESSED_SRGB_ALPHA_S3TC_DXT3_EXT: uint32;
  /** @range 35919 35919 */
  readonly COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT: uint32;
}

// The mode, type and factor values below are the WebGL constants, which these objects do not carry.

interface ANGLE_instanced_arrays {
  /**
   * @requires 0 <= mode && mode <= 6
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   * @requires primcount <= Int32.MAX_VALUE
   */
  drawArraysInstancedANGLE(
    mode: int,
    first: NonNegativeInteger,
    count: NonNegativeInteger,
    primcount: NonNegativeInteger,
  ): void;

  /**
   * @requires 0 <= mode && mode <= 6
   * @requires count <= Int32.MAX_VALUE
   * @requires type === 5121 || type === 5123
   * @requires type !== 5123 || offset % 2 === 0
   * @requires primcount <= Int32.MAX_VALUE
   */
  drawElementsInstancedANGLE(
    mode: int,
    count: NonNegativeInteger,
    type: int,
    offset: NonNegativeInteger,
    primcount: NonNegativeInteger,
  ): void;

  vertexAttribDivisorANGLE(index: uint32, divisor: uint32): void;
}

// The limit on the draw buffer index is not checked.
interface OES_draw_buffers_indexed {
  /** @requires target === 3042 */
  enableiOES(target: int, index: uint32): void;

  /** @requires target === 3042 */
  disableiOES(target: int, index: uint32): void;

  /** @requires mode === 32774 || mode === 32778 || mode === 32779 || mode === 32775 || mode === 32776 */
  blendEquationiOES(buf: uint32, mode: int): void;

  /**
   * @requires modeRGB === 32774 || modeRGB === 32778 || modeRGB === 32779 || modeRGB === 32775 || modeRGB === 32776
   * @requires modeAlpha === 32774 || modeAlpha === 32778 || modeAlpha === 32779 || modeAlpha === 32775 || modeAlpha === 32776
   */
  blendEquationSeparateiOES(buf: uint32, modeRGB: int, modeAlpha: int): void;

  /**
   * @requires src === 0 || src === 1 || (768 <= src && src <= 776) || (32769 <= src && src <= 32772)
   * @requires dst === 0 || dst === 1 || (768 <= dst && dst <= 776) || (32769 <= dst && dst <= 32772)
   * @requires !(32769 <= src && src <= 32770 && 32771 <= dst && dst <= 32772)
   * @requires !(32769 <= dst && dst <= 32770 && 32771 <= src && src <= 32772)
   */
  blendFunciOES(buf: uint32, src: int, dst: int): void;

  /**
   * @requires srcRGB === 0 || srcRGB === 1 || (768 <= srcRGB && srcRGB <= 776) || (32769 <= srcRGB && srcRGB <= 32772)
   * @requires dstRGB === 0 || dstRGB === 1 || (768 <= dstRGB && dstRGB <= 776) || (32769 <= dstRGB && dstRGB <= 32772)
   * @requires srcAlpha === 0 || srcAlpha === 1 || (768 <= srcAlpha && srcAlpha <= 776) || (32769 <= srcAlpha && srcAlpha <= 32772)
   * @requires dstAlpha === 0 || dstAlpha === 1 || (768 <= dstAlpha && dstAlpha <= 776) || (32769 <= dstAlpha && dstAlpha <= 32772)
   * @requires !(32769 <= srcRGB && srcRGB <= 32770 && 32771 <= dstRGB && dstRGB <= 32772)
   * @requires !(32769 <= dstRGB && dstRGB <= 32770 && 32771 <= srcRGB && srcRGB <= 32772)
   */
  blendFuncSeparateiOES(buf: uint32, srcRGB: int, dstRGB: int, srcAlpha: int, dstAlpha: int): void;

  colorMaskiOES(buf: uint32, r: boolean, g: boolean, b: boolean, a: boolean): void;
}
