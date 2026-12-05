import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { optimizeCatalogImage, MAX_MEDIA_BYTES } from './catalogMedia.js';

test('compressão preserva dimensões, pixels RGBA e não aumenta o arquivo', async () => {
  const input = await sharp({ create: { width: 800, height: 450, channels: 4, background: { r: 215, g: 255, b: 50, alpha: 0.5 } } }).png({ compressionLevel: 0 }).toBuffer();
  const output = await optimizeCatalogImage(input);
  assert.ok(output.data.length < input.length);
  const before = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const after = await sharp(output.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(after.info.width, before.info.width);
  assert.equal(after.info.height, before.info.height);
  assert.deepEqual(after.data, before.data);
});
test('JPG não recebe nova compressão com perdas', async () => {
  const input = await sharp({ create: { width: 128, height: 96, channels: 3, background: '#485c70' } }).jpeg().toBuffer();
  const output = await optimizeCatalogImage(input);
  assert.ok(output.data.length <= input.length);
  assert.deepEqual(await sharp(input).ensureAlpha().raw().toBuffer(), await sharp(output.data).ensureAlpha().raw().toBuffer());
});
test('arquivo inválido, formato não permitido e tamanho excessivo são rejeitados', async () => {
  await assert.rejects(() => optimizeCatalogImage(Buffer.from('not an image')));
  await assert.rejects(() => optimizeCatalogImage(Buffer.alloc(MAX_MEDIA_BYTES + 1)), /5 MB/);
  await assert.rejects(() => optimizeCatalogImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')), /JPG/);
});
