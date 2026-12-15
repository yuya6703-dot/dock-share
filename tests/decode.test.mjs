import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { APPS, codeFromHash, decodeShare } from '../decode.js';

// 各アプリの src/core/share.ts の encodeShareCode で作ったコード（中身はサンプル）
const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));
const LINK = 'https://yuya6703-dot.github.io/dock-share/#';

test('PromptDock Lite のコード: タイトル・本文・説明・AI・種類・入力欄を読める', async () => {
  const result = await decodeShare(`#${fixtures.promptdock}`);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.app, 'pd1');
  assert.equal(result.note.title, '翻訳（サンプル）😀');
  assert.equal(result.note.body, '次の文を{{言語}}に翻訳してください。\n\n{{選択テキスト}}');
  assert.equal(result.note.description, '説明の行\n<b>太字にならない</b>');
  assert.deepEqual(result.note.meta, ['Claude', 'スクリプト']);
  assert.deepEqual(result.note.variables, ['言語']);
});

test('Memo Dock のコード: 本文の記号はそのまま文字として返す（説明がなければ空）', async () => {
  const result = await decodeShare(LINK + fixtures.memodock);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.app, 'md1');
  assert.deepEqual(result.note, { title: '買い物メモ', body: '牛乳\n卵\n<script>alert(1)</script>', description: '', meta: [], variables: [] });
  const withDescription = await decodeShare(`#${fixtures.memodockWithDescription}`);
  assert.equal(withDescription.note.description, '来週も続ける');
});

test('アプリで取り込むためのスキームを、アプリごとに持つ', () => {
  assert.equal(APPS.pd1.scheme, 'promptdock://import/');
  assert.equal(APPS.md1.scheme, 'memodock://import/');
});

test('リンク全体・# 付き・前後の空白や改行が混ざっても、コード部分を取り出す', () => {
  assert.equal(codeFromHash(`${LINK}md1.abc`), 'md1.abc');
  assert.equal(codeFromHash('#pd1.a-b_c'), 'pd1.a-b_c');
  assert.equal(codeFromHash('  #md1.ab\n cd  '), 'md1.abcd');
  assert.equal(codeFromHash(''), '');
});

test('ブラウザに DecompressionStream がなくても読める（iPhone の Safari・LINE の中のブラウザ）', async () => {
  const saved = globalThis.DecompressionStream;
  delete globalThis.DecompressionStream;
  try {
    const result = await decodeShare(`#${fixtures.promptdock}`);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.note.title, '翻訳（サンプル）😀');
  } finally {
    globalThis.DecompressionStream = saved;
  }
});

test('LINE などがリンクの後ろに付けた文字（?… や記号・空白）は無視して読む', async () => {
  for (const tail of ['?openExternalBrowser=1', '&utm_source=line', '%20', ')', '　']) {
    const result = await decodeShare(`${LINK}${fixtures.memodock}${tail}`);
    assert.equal(result.ok, true, `後ろに ${tail}: ${result.error}`);
    assert.equal(result.code, fixtures.memodock);
  }
});

test('途中で切れたリンクは、届いた文字数を添えて「壊れています」と伝える', async () => {
  const cut = fixtures.memodock.slice(0, 60);
  const result = await decodeShare(`#${cut}`);
  assert.equal(result.ok, false);
  assert.match(result.error, /壊れています（届いたのは 60 文字/);
});

test('空のリンクは「エラーなし」で返す（ページの説明を出す）', async () => {
  assert.deepEqual(await decodeShare(''), { ok: false, error: '' });
  assert.deepEqual(await decodeShare('#'), { ok: false, error: '' });
});

test('信頼できない入力: 形式違い・壊れたコード・圧縮爆弾・新しい版・形の違う中身は断る', async () => {
  const fails = async (input, pattern) => {
    const result = await decodeShare(input);
    assert.equal(result.ok, false, `通ってしまった: ${input.slice(0, 40)}`);
    assert.match(result.error, pattern);
  };
  await fails('#hello', /共有リンクではありません/);
  await fails('#xx1.abc', /共有リンクではありません/);
  await fails('#md1.<script>', /共有リンクではありません/);
  await fails(`#${fixtures.memodock.slice(0, 40)}`, /壊れています/);
  await fails(`#md1.${'A'.repeat(1_000_001)}`, /長すぎます/);
  await fails(`#${fixtures.tooLarge}`, /大きすぎます/);
  await fails(`#${fixtures.futureVersion}`, /新しい形式/);
  await fails(`#${fixtures.wrongShape}`, /形が正しくありません/);
});
