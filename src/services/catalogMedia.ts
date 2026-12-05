import sharp from 'sharp';

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export async function optimizeCatalogImage(input: Buffer) {
  if (!input.length || input.length > MAX_MEDIA_BYTES) throw new Error('Use arquivos de até 5 MB.');
  const metadata = await sharp(input, { limitInputPixels: 12_000_000 }).metadata();
  const formats: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  const mime = formats[metadata.format ?? ''];
  if (!mime || (metadata.pages ?? 1) > 1) throw new Error('Envie JPG, PNG ou WebP sem animação.');
  if (!metadata.width || !metadata.height || metadata.width > 8192 || metadata.height > 8192) throw new Error('Use imagens de até 8192 pixels por lado e 12 megapixels.');
  // High bit depth must not be reduced to 8 bits by WebP conversion.
  if (metadata.depth !== 'uchar') return { data: input, mime, originalBytes: input.length };
  const optimized = await sharp(input, { limitInputPixels: 12_000_000 })
    .autoOrient().keepIccProfile().webp({ lossless: true, effort: 6 }).toBuffer();
  if (optimized.length >= input.length) return { data: input, mime, originalBytes: input.length };
  // Verify decoded pixels, including alpha, instead of assuming encoder settings suffice.
  const originalPixels = await sharp(input).autoOrient().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const optimizedPixels = await sharp(optimized).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (originalPixels.info.width !== optimizedPixels.info.width || originalPixels.info.height !== optimizedPixels.info.height || !originalPixels.data.equals(optimizedPixels.data)) {
    return { data: input, mime, originalBytes: input.length };
  }
  return { data: optimized, mime: 'image/webp', originalBytes: input.length };
}
