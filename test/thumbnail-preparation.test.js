'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('production thumbnail preparation emits 320x180 WebP with high-quality scaling', async () => {
  let dimensions;
  let crop;
  let closed = false;
  const draw = { drawImage: (...args) => { crop = args.slice(1); } };
  class Canvas {
    constructor(width, height) { dimensions = [width, height]; }
    getContext() { return draw; }
    async convertToBlob(options) {
      assert.equal(options.type, 'image/webp');
      return { type: 'image/webp', arrayBuffer: async () => Uint8Array.from([1,2,3]).buffer };
    }
  }
  const context = vm.createContext({ OffscreenCanvas: Canvas,
    fetch: async () => ({ blob: async () => ({}) }),
    createImageBitmap: async () => ({ width: 1920, height: 1080, close() { closed = true; } }),
    btoa: value => Buffer.from(value, 'binary').toString('base64')
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../background/thumbnails.js'), 'utf8'), context);
  const result = await context.QuickSwitchThumbnails.prepareSwitcherThumbnailDataUrl('data:image/jpeg;base64,INPUT');
  assert.deepEqual(dimensions, [320,180]);
  assert.deepEqual(crop, [0,0,1920,1080,0,0,320,180]);
  assert.equal(draw.imageSmoothingEnabled, true);
  assert.equal(draw.imageSmoothingQuality, 'high');
  assert.equal(closed, true);
  assert.equal(result, 'data:image/webp;base64,AQID');
});
