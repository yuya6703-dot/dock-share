/* ============================================================================
 * 共有リンクの閲覧ページ（スマホ・アプリのない PC 向け）
 * ---------------------------------------------------------------------------
 * URL の # より後ろ（共有コード）をこのページの中で読み、タイトル・本文・説明を出す。
 * 中身は必ず textContent で入れる（誰でも作れるリンクなので、HTML として解釈させない）。
 * ========================================================================= */

import { APPS, openShare, shortIdFrom } from './decode.js?v=3';

const sheet = document.getElementById('sheet');
const toast = document.getElementById('toast');
let toastTimer = 0;

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

/** クリップボードへ。使えないブラウザでは、選択してコピーする昔の方法で試す */
async function copyText(value, done) {
  try {
    await navigator.clipboard.writeText(value);
    showToast(done);
    return;
  } catch {
    // 下の方法で試す
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.className = 'offscreen';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  showToast(ok ? done : 'コピーできませんでした。長押しして選んでください');
}

function showMessage(title, detail) {
  const heading = document.createElement('h1');
  heading.textContent = title;
  const paragraph = document.createElement('p');
  paragraph.className = 'status';
  paragraph.textContent = detail;
  sheet.replaceChildren(heading, paragraph);
  document.title = title;
}

function render(result) {
  const { app, code, note } = result;
  const info = APPS[app];
  const fragment = document.getElementById('note-template').content.cloneNode(true);
  const field = (name) => fragment.querySelector(`[data-field="${name}"]`);

  field('app').textContent = info.name;
  field('title').textContent = note.title || '無題';
  field('meta').textContent = note.meta.join(' · ');
  field('meta').hidden = note.meta.length === 0;
  field('body-label').textContent = info.bodyLabel;
  field('body').textContent = note.body || '（空です）';
  field('variables').textContent = note.variables.length ? `入力欄: ${note.variables.join('、')}` : '';
  field('variables').hidden = note.variables.length === 0;
  field('description').textContent = note.description;
  field('desc-section').hidden = !note.description;
  field('app-hint').textContent = `${info.name} が入っている PC では「アプリで取り込む」で、手元に保存できます。開かないときは、共有コードをコピーしてアプリの「共有コードを取り込む」に貼り付けてください。`;
  // コードは decode.js で英数字・記号 3 種だけと確かめてある
  field('open-app').href = info.scheme + code;
  field('privacy').textContent = result.short
    ? '中身は共有した人の GitHub に、一覧に出ない Gist として置かれています。リンクを知っている人は誰でも読めます。'
    : '中身はこのリンクの中だけにあり、どこのサーバーにも送られていません。';

  const copyBody = fragment.querySelector('[data-action="copy-body"]');
  copyBody.textContent = `${info.bodyLabel}をコピー`;
  copyBody.addEventListener('click', () => void copyText(note.body, `${info.bodyLabel}をコピーしました`));
  fragment.querySelector('[data-action="copy-all"]').addEventListener('click', () => {
    const parts = [note.title, '', note.body];
    if (note.description) parts.push('', '――――― 説明 ―――――', note.description);
    void copyText(parts.join('\n'), 'タイトル・本文・説明をコピーしました');
  });
  fragment.querySelector('[data-action="copy-code"]').addEventListener('click', () => void copyText(code, '共有コードをコピーしました'));

  sheet.replaceChildren(fragment);
  document.title = `${note.title || '無題'}（${info.name}）`;
}

async function show() {
  if (shortIdFrom(location.hash)) showMessage('読み込んでいます…', 'GitHub から共有の中身を読み込んでいます。');
  const result = await openShare(location.hash);
  if (result.ok) render(result);
  else if (!result.error) showMessage('共有されたメモを開くページです', 'PromptDock Lite・Memo Dock の「スマホでも開けるリンク」を開くと、ここに中身が出ます。');
  else showMessage('開けませんでした', result.error);
}

window.addEventListener('hashchange', () => void show());
void show();
