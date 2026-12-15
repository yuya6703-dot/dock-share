import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SHARE_FILE, openShare, shortIdFrom } from '../decode.js';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));
const ID = 'aa5a315d61ae9438b18d0123456789ab';
const LINK = `https://yuya6703-dot.github.io/dock-share/#g.${ID}`;

/** GitHub の代わり。呼ばれた URL を記録する */
function fakeGitHub(routes) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    if (route === 'offline') throw new TypeError('Failed to fetch');
    return new Response(typeof route.body === 'string' ? route.body : JSON.stringify(route.body), { status: route.status ?? 200 });
  };
  return { fetchImpl, calls };
}
const gistUrl = `https://api.github.com/gists/${ID}`;
const gistWith = (file) => ({ [gistUrl]: { body: { files: { [SHARE_FILE]: file } } } });

test('短いリンク: # の後ろの g.<ID> から Gist の ID を取り出す（後ろに付いた文字は無視）', () => {
  assert.equal(shortIdFrom(LINK), ID);
  assert.equal(shortIdFrom(`${LINK}?openExternalBrowser=1`), ID);
  assert.equal(shortIdFrom(`#g.${ID.toUpperCase()}`), ID);
  assert.equal(shortIdFrom(`#${fixtures.memodock}`), null);
  assert.equal(shortIdFrom('#g.xyz'), null);
  assert.equal(shortIdFrom('#g.../../etc'), null);
});

test('短いリンク: Gist の dock-share.txt にある共有コードを読み、長いリンクと同じ中身を出す', async () => {
  const { fetchImpl, calls } = fakeGitHub(gistWith({ content: `${fixtures.memodockWithDescription}\n` }));
  const result = await openShare(LINK, fetchImpl);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.short, true);
  assert.equal(result.app, 'md1');
  assert.equal(result.note.title, '会議');
  assert.deepEqual(calls, [gistUrl]);
});

test('短いリンク: 1 MB を超えて途中までしか返らないときは、GitHub の本体から読み直す（ほかの取得先は断る）', async () => {
  const raw = 'https://gist.githubusercontent.com/someone/raw/dock-share.txt';
  const ok = fakeGitHub({ ...gistWith({ truncated: true, content: 'md1.途中', raw_url: raw }), [raw]: { body: fixtures.promptdock } });
  const result = await openShare(LINK, ok.fetchImpl);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.app, 'pd1');
  assert.deepEqual(ok.calls, [gistUrl, raw]);

  const evil = fakeGitHub(gistWith({ truncated: true, raw_url: 'https://evil.example/x' }));
  const refused = await openShare(LINK, evil.fetchImpl);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /取得先が正しくありません/);
  assert.deepEqual(evil.calls, [gistUrl]);
});

test('短いリンク: 消された・上限・通信できない・中身が違うときは、理由を伝える', async () => {
  const cases = [
    [{}, /見つかりません/],
    [{ [gistUrl]: { status: 403, body: '{}' } }, /上限/],
    [{ [gistUrl]: 'offline' }, /接続できませんでした/],
    [{ [gistUrl]: { body: { files: { 'other.txt': { content: 'x' } } } } }, /共有の中身がありません/],
    [gistWith({ content: '<script>alert(1)</script>' }), /共有リンクではありません/],
  ];
  for (const [routes, pattern] of cases) {
    const result = await openShare(LINK, fakeGitHub(routes).fetchImpl);
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
  }
});

test('長いリンクは GitHub に問い合わせない', async () => {
  const { fetchImpl, calls } = fakeGitHub({});
  const result = await openShare(`#${fixtures.memodock}`, fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.short, undefined);
  assert.deepEqual(calls, []);
});
