/* ============================================================================
 * 共有コードを読む（PromptDock Lite の pd1. / Memo Dock の md1.）
 * ---------------------------------------------------------------------------
 *   共有コード = 接頭辞 + base64url(deflate-raw(JSON))。各アプリの src/core/share.ts と同じ形式
 *   リンクは 2 種類:
 *     長いリンク … https://…/dock-share/#<共有コード>。# より後ろはブラウザがサーバーへ送らないので、
 *                  中身はリンクとこのページの中だけで扱われる
 *     短いリンク … https://…/dock-share/#g.<Gist の ID>。アプリが共有コードを非公開の Gist（ファイル dock-share.txt）に
 *                  置いたもの。このページが GitHub の API から読み込む（ログインは不要。1 時間に 60 回まで）
 *
 * コードは誰でも作れる「信頼できない入力」として扱う:
 *   - 長さと、展開後の大きさに上限を設ける（小さなコードが巨大に膨らむ圧縮爆弾を防ぐ）
 *   - 形（文字列か）を確かめ、知らない項目は使わない。画面には文字としてだけ出す（HTML として解釈しない）
 * ========================================================================= */

import { InflateError, inflateRaw } from './inflate.js?v=3';

export const MAX_CODE_CHARS = 1_000_000;
export const MAX_JSON_BYTES = 1024 * 1024;
/** # の後ろから、共有コードの部分だけを探す（LINE などが後ろに ?… や記号を付けても読めるように） */
const CODE_PATTERN = /(pd1|md1)\.([A-Za-z0-9_-]+)/;
/** 短いリンク（# の直後が g.<Gist の ID>） */
const SHORT_PATTERN = /^g\.([0-9a-fA-F]{20,64})/;
const GIST_API = 'https://api.github.com/gists/';
const GIST_RAW = 'https://gist.githubusercontent.com/';
/** アプリが Gist に置くファイルの名前（各アプリの Rust 側と同じ） */
export const SHARE_FILE = 'dock-share.txt';

export const APPS = Object.freeze({
  pd1: Object.freeze({ name: 'PromptDock Lite', scheme: 'promptdock://import/', bodyLabel: 'プロンプト' }),
  md1: Object.freeze({ name: 'Memo Dock', scheme: 'memodock://import/', bodyLabel: '本文' }),
});

const KIND_LABELS = Object.freeze({ prompt: 'プロンプト', script: 'スクリプト', command: 'コマンド' });

/** location.hash（または貼り付けた URL）から共有コードを取り出す。見つからなければ空文字 */
export function codeFromHash(hash) {
  const text = String(hash ?? '').trim();
  const fragment = text.includes('#') ? text.slice(text.indexOf('#') + 1) : text;
  return fragment.replace(/\s+/g, '');
}

function fromBase64Url(text) {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  let binary;
  try {
    binary = atob(base64);
  } catch {
    throw new Error('共有リンクが壊れています（途中で切れていないか確かめてください）');
  }
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

/** 展開する（ブラウザの DecompressionStream は Safari で使えないことがあるので、inflate.js で行う） */
function inflate(bytes, received) {
  try {
    return inflateRaw(bytes, MAX_JSON_BYTES);
  } catch (error) {
    if (error instanceof InflateError && error.reason === 'too-large') throw new Error('共有リンクの中身が大きすぎます');
    throw new Error(`共有リンクが壊れています（届いたのは ${received.toLocaleString()} 文字。途中で切れていないか確かめてください）`);
  }
}

const text = (value) => (typeof value === 'string' ? value : '');

function fromPromptDock(data) {
  const prompt = data.prompt;
  if (!prompt || typeof prompt !== 'object' || Array.isArray(prompt) || typeof prompt.title !== 'string') return null;
  const meta = [text(prompt.ai), KIND_LABELS[prompt.kind] ?? ''].filter(Boolean);
  const variables = Array.isArray(prompt.variables)
    ? prompt.variables.map((variable) => text(variable?.name)).filter(Boolean)
    : [];
  return { title: prompt.title, body: text(prompt.template), description: text(prompt.description), meta, variables };
}

function fromMemoDock(data) {
  if (typeof data.t !== 'string' || typeof data.b !== 'string' || (data.d !== undefined && typeof data.d !== 'string')) return null;
  return { title: data.t, body: data.b, description: text(data.d), meta: [], variables: [] };
}

/**
 * 共有コードを読む。
 * 成功: { ok: true, app: 'pd1' | 'md1', code, note: { title, body, description, meta, variables } }
 * 失敗: { ok: false, error }（画面にそのまま出せる日本語）
 */
export async function decodeShare(input) {
  const fragment = codeFromHash(input);
  if (!fragment) return { ok: false, error: '' };
  if (fragment.length > MAX_CODE_CHARS) return { ok: false, error: '共有リンクが長すぎます' };
  const match = CODE_PATTERN.exec(fragment);
  if (!match) return { ok: false, error: 'PromptDock Lite・Memo Dock の共有リンクではありません（途中で切れていないか確かめてください）' };
  const [code, app, payload] = match;
  try {
    const json = inflate(fromBase64Url(payload), code.length);
    let data;
    try {
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
    } catch {
      throw new Error('共有リンクが壊れています（途中で切れていないか確かめてください）');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('共有リンクの中身の形が正しくありません');
    if (data.v !== 1) throw new Error('このページでは読めない、新しい形式の共有リンクです');
    const note = app === 'pd1' ? fromPromptDock(data) : fromMemoDock(data);
    if (!note) throw new Error('共有リンクの中身の形が正しくありません');
    return { ok: true, app, code, note };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 短いリンクなら Gist の ID、そうでなければ null */
export function shortIdFrom(hash) {
  const match = SHORT_PATTERN.exec(codeFromHash(hash));
  return match ? match[1].toLowerCase() : null;
}

/** 短いリンクの Gist から共有コードを読む（失敗したら、画面にそのまま出せる日本語の Error） */
export async function fetchShortCode(id, fetchImpl = globalThis.fetch) {
  const get = async (url, options) => {
    try {
      return await fetchImpl(url, options);
    } catch {
      throw new Error('GitHub に接続できませんでした。電波のよいところで開き直してください');
    }
  };
  const response = await get(GIST_API + id, { headers: { Accept: 'application/vnd.github+json' } });
  if (response.status === 404) throw new Error('共有が見つかりません（消されたか、リンクが途中で切れています）');
  if (response.status === 403 || response.status === 429) {
    throw new Error('GitHub の読み込みの上限（1 時間に 60 回）に達しました。しばらくしてから開き直してください');
  }
  if (!response.ok) throw new Error(`GitHub から読み込めませんでした（HTTP ${response.status}）`);
  let gist;
  try {
    gist = await response.json();
  } catch {
    throw new Error('GitHub の応答を読めませんでした');
  }
  const file = gist && typeof gist === 'object' && gist.files ? gist.files[SHARE_FILE] : null;
  if (!file || typeof file !== 'object') throw new Error('この Gist には共有の中身がありません');
  let content = file.content;
  // 1 MB を超えるファイルは API の応答では途中までなので、本体を読み直す（取得先は GitHub に限る）
  if (file.truncated === true) {
    if (typeof file.raw_url !== 'string' || !file.raw_url.startsWith(GIST_RAW)) throw new Error('共有の中身の取得先が正しくありません');
    const raw = await get(file.raw_url);
    if (!raw.ok) throw new Error(`GitHub から読み込めませんでした（HTTP ${raw.status}）`);
    content = await raw.text();
  }
  if (typeof content !== 'string') throw new Error('この Gist には共有の中身がありません');
  if (content.length > MAX_CODE_CHARS) throw new Error('共有の中身が大きすぎます');
  return content.trim();
}

/**
 * ページの # の後ろを開く。長いリンクはその場で、短いリンクは GitHub から読んでから decodeShare と同じ形で返す。
 * 短いリンクのときは short: true を付ける（画面の説明文を変えるため）
 */
export async function openShare(hash, fetchImpl = globalThis.fetch) {
  const id = shortIdFrom(hash);
  if (!id) return decodeShare(hash);
  let code;
  try {
    code = await fetchShortCode(id, fetchImpl);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const result = await decodeShare(code);
  return result.ok ? { ...result, short: true } : result;
}
