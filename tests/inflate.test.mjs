import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constants, deflateRawSync } from 'node:zlib';

import { InflateError, inflateRaw } from '../inflate.js';

const LIMIT = 8 * 1024 * 1024;

/** 再現できる乱数（毎回同じ入力で確かめる） */
function random(seed, length) {
  const bytes = new Uint8Array(length);
  let state = seed >>> 0;
  for (let i = 0; i < length; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    bytes[i] = state >>> 24;
  }
  return bytes;
}

const japanese = new TextEncoder().encode(
  Array.from({ length: 400 }, (_, i) => `${i + 1}行目: 原因の特定と検証を重視するエンジニアです。絵文字😀も、改行も、タブ\tも含む。`).join('\n'),
);
const inputs = {
  空: new Uint8Array(0),
  '1 バイト': new Uint8Array([65]),
  日本語: japanese,
  乱数: random(1, 100_000),
  '長い繰り返し（遠い距離の参照）': (() => {
    const block = random(2, 30_000);
    const out = new Uint8Array(200_000);
    for (let i = 0; i < out.length; i += 1) out[i] = block[i % block.length];
    return out;
  })(),
  同じ文字: new Uint8Array(300_000).fill(120),
};
const modes = {
  '無圧縮（stored）': { level: 0 },
  '固定ハフマン': { strategy: constants.Z_FIXED },
  既定: {},
  最大圧縮: { level: 9 },
  ハフマンのみ: { strategy: constants.Z_HUFFMAN_ONLY },
  RLE: { strategy: constants.Z_RLE },
};

test('zlib で圧縮したものを、どの形式でも元どおりに展開できる', () => {
  for (const [inputName, input] of Object.entries(inputs)) {
    for (const [modeName, options] of Object.entries(modes)) {
      const compressed = new Uint8Array(deflateRawSync(input, options));
      const output = inflateRaw(compressed, LIMIT);
      assert.equal(Buffer.compare(Buffer.from(output), Buffer.from(input)), 0, `${inputName} × ${modeName}`);
    }
  }
});

test('ブラウザの CompressionStream で圧縮したもの（アプリと同じ作り方）も展開できる', async () => {
  const stream = new Blob([japanese]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  assert.deepEqual(inflateRaw(compressed, LIMIT), japanese);
});

test('途中で切れた入力・ありえない入力は InflateError で止まる', () => {
  const compressed = new Uint8Array(deflateRawSync(japanese));
  for (const cut of [1, 10, Math.floor(compressed.length / 2), compressed.length - 1]) {
    assert.throws(() => inflateRaw(compressed.subarray(0, cut), LIMIT), InflateError, `${cut} バイトで切ったもの`);
  }
  // ブロックの種類 3 は存在しない
  assert.throws(() => inflateRaw(new Uint8Array([0b111]), LIMIT), (error) => error instanceof InflateError && error.reason === 'bad-data');
  // 無圧縮ブロックの長さの検査値が合わない
  assert.throws(() => inflateRaw(new Uint8Array([1, 5, 0, 0, 0]), LIMIT), (error) => error.reason === 'bad-data');
});

test('展開すると上限を超えるもの（圧縮爆弾）は、上限の手前で止まる', () => {
  const bomb = new Uint8Array(deflateRawSync(new Uint8Array(5_000_000)));
  assert.ok(bomb.length < 10_000);
  assert.throws(() => inflateRaw(bomb, 1024 * 1024), (error) => error instanceof InflateError && error.reason === 'too-large');
});
