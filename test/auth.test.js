/**
 * アプリ（GitHub Pages）からの API 呼び出しとログイン（登録コード・端末トークン）の確認。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createGas } = require('../dev/gas-mock.js');

function world() {
  const g = createGas({ user: 'admin@example.com' });
  g.call('setup');
  return g;
}

test('setup で管理者の登録コードが発行され、ログインできる（コードは1回限り）', () => {
  const g = createGas({ user: 'admin@example.com' });
  const msg = g.call('setup');
  const code = msg.match(/登録コード: (\w{4}-\w{4})/)[1];
  const r = g.post({ fn: 'login', args: ['Admin@Example.com', code.toLowerCase(), 'iPhone'] });
  assert.equal(r.ok, true);
  assert.ok(r.result.token.length >= 40);
  const boot = g.post({ fn: 'api_bootstrap', token: r.result.token });
  assert.equal(boot.ok, true);
  assert.equal(boot.result.user.isAdmin, true);
  // 同じコードはもう使えない
  const again = g.post({ fn: 'login', args: ['admin@example.com', code, 'iPhone'] });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'AUTH');
  // シートにはトークン・コードそのものは残らない
  const dev = g.sheetRows('端末')[0];
  assert.notEqual(dev['トークンハッシュ'], r.result.token);
  assert.equal(dev['トークンハッシュ'].length, 64);
});

test('新しいコーチを登録すると登録コードが返り、入力者としてログインできる', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const r = g.post({ fn: 'api_saveCoach', args: [{ email: 'coach@example.com', name: '佐藤', role: '入力者' }], token: admin });
  assert.equal(r.ok, true);
  assert.match(r.result.login.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const login = g.post({ fn: 'login', args: ['coach@example.com', r.result.login.code, 'Android'] });
  assert.equal(login.ok, true);
  const t = login.result.token;
  assert.equal(g.post({ fn: 'api_bootstrap', token: t }).result.user.isAdmin, false);
  const denied = g.post({ fn: 'api_savePlayer', args: [{ '氏名': 'x', '入学年度': 2026 }], token: t });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /管理者のみ/);
});

test('トークンなし・偽トークンは AUTH エラー。エディタ実行者（Session）にはフォールバックしない', () => {
  const g = world();
  for (const token of [undefined, '', 'x'.repeat(60)]) {
    const r = g.post({ fn: 'api_bootstrap', token });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'AUTH');
  }
  assert.equal(g.post({ fn: 'api_unknown', token: 'x' }).ok, false);
  assert.equal(g.post({ fn: 'setup', token: 'x' }).ok, false);
  assert.equal(g.post({ fn: 'issueLoginCode_', args: ['admin@example.com'] }).ok, false);
});

test('登録コードを5回間違えるとロックされ、再発行で解除される', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const issued = g.post({ fn: 'api_saveCoach', args: [{ email: 'c@example.com', name: 'C', role: '入力者' }], token: admin }).result.login.code;
  for (let i = 0; i < 5; i++) assert.equal(g.post({ fn: 'login', args: ['c@example.com', 'ZZZZ-ZZZZ', 'x'] }).ok, false);
  const locked = g.post({ fn: 'login', args: ['c@example.com', issued, 'x'] });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /失敗が続いた/);
  const fresh = g.post({ fn: 'api_issueLoginCode', args: ['c@example.com'], token: admin }).result.code;
  assert.equal(g.post({ fn: 'login', args: ['c@example.com', fresh, 'x'] }).ok, true);
});

test('期限切れの登録コードは使えない', () => {
  const g = world();
  const code = g.call('issueLoginCode_', 'admin@example.com', 't').code;
  const sh = g.spreadsheet().getSheetByName('コーチ');
  const col = sh.data[0].indexOf('登録コード期限');
  sh.data[1][col] = '2020-01-01 00:00:00';
  const r = g.post({ fn: 'login', args: ['admin@example.com', code, 'x'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /有効期限/);
});

test('コーチを無効にする・全端末ログアウト・ログアウトで、トークンが使えなくなる', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const code = g.post({ fn: 'api_saveCoach', args: [{ email: 'c@example.com', name: 'C', role: '入力者' }], token: admin }).result.login.code;
  const t1 = g.post({ fn: 'login', args: ['c@example.com', code, 'a'] }).result.token;
  assert.equal(g.post({ fn: 'api_bootstrap', token: t1 }).ok, true);
  // 全端末ログアウト
  assert.equal(g.post({ fn: 'api_revokeDevices', args: ['c@example.com'], token: admin }).result.revoked, 1);
  assert.equal(g.post({ fn: 'api_bootstrap', token: t1 }).code, 'AUTH');
  // 再ログイン → 無効化
  const t2 = g.post({ fn: 'login', args: ['c@example.com', g.post({ fn: 'api_issueLoginCode', args: ['c@example.com'], token: admin }).result.code, 'b'] }).result.token;
  g.post({ fn: 'api_saveCoach', args: [{ email: 'c@example.com', name: 'C', role: '入力者', enabled: false }], token: admin });
  assert.equal(g.post({ fn: 'api_bootstrap', token: t2 }).code, 'AUTH');
  // 自分の端末のログアウト
  assert.equal(g.post({ fn: 'logout', token: admin }).ok, true);
  assert.equal(g.post({ fn: 'api_bootstrap', token: admin }).code, 'AUTH');
});

test('API 経由の保存は、端末トークンの本人が入力者として記録される', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  g.post({ fn: 'api_savePlayer', args: [{ '氏名': '明聖 太郎', '入学年度': 2026 }], token: admin });
  g.post({ fn: 'api_createSession', args: [{ date: '2026-12-19' }], token: admin });
  const code = g.post({ fn: 'api_saveCoach', args: [{ email: 'c@example.com', name: '佐藤コーチ', role: '入力者' }], token: admin }).result.login.code;
  const t = g.post({ fn: 'login', args: ['c@example.com', code, 'x'] }).result.token;
  const r = g.post({ fn: 'api_saveRecords', args: ['S20261219', [{ playerId: 'P2026-001', itemCode: 'bench', weight: '55', reps: '5' }]], token: t });
  assert.equal(r.ok, true);
  assert.equal(g.sheetRows('測定記録')[0]['入力者'], '佐藤コーチ');
  assert.equal(g.sheetRows('測定記録')[0]['推定1RMkg'], 64.2);
});

test('アプリ用の web/calc.js は src/Calc.js と同じ内容（npm run sync で揃える）', () => {
  const a = fs.readFileSync(path.join(__dirname, '..', 'src', 'Calc.js'), 'utf8');
  const b = fs.readFileSync(path.join(__dirname, '..', 'web', 'calc.js'), 'utf8');
  assert.equal(b, a);
});

test('スマホ設定ページ用の web/gas-code.txt は src/ をまとめた最新版（npm run sync で揃える）', () => {
  const { buildBundle } = require('../dev/bundle.js');
  const b = fs.readFileSync(path.join(__dirname, '..', 'web', 'gas-code.txt'), 'utf8');
  assert.equal(b, buildBundle());
});
