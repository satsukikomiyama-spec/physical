/**
 * 配布用（初心者向け）の1ファイル版が、そのまま GAS で動くことを確認する。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { createGas } = require('../dev/gas-mock.js');

const root = path.join(__dirname, '..');
const bundle = path.join(root, 'dist', '配布用', '1_GASに貼り付け', 'コード.gs');

test('配布用フォルダを作ると、コード.gs・アプリのファイル・ガイドがそろう', () => {
  execFileSync(process.execPath, [path.join(root, 'dev', 'build-dist.js')]);
  assert.ok(fs.existsSync(bundle));
  const web = path.join(root, 'dist', '配布用', '2_GitHubにアップロード');
  for (const f of ['index.html', 'app.js', 'calc.js', 'config.js', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'lib/chart.umd.js']) {
    assert.ok(fs.existsSync(path.join(web, f)), f);
  }
  assert.ok(fs.existsSync(path.join(root, 'dist', '配布用', 'はじめに読む_設定ガイド.html')));
});

test('コード.gs だけで setup → ログイン → 保存 → 計算テストまで動く', () => {
  const g = createGas({ user: 'bu@example.com', bundle });
  const msg = g.call('setup');
  const code = msg.match(/登録コード: (\w{4}-\w{4})/)[1];
  assert.equal(g.call('runCalcTests'), '18/18 件成功');
  const login = g.post({ fn: 'login', args: ['bu@example.com', code, 'iPhone'] });
  assert.equal(login.ok, true);
  const t = login.result.token;
  g.post({ fn: 'api_savePlayer', args: [{ '氏名': '明聖 太郎', '入学年度': 2026 }], token: t });
  g.post({ fn: 'api_createSession', args: [{ date: '2026-12-19' }], token: t });
  const r = g.post({ fn: 'api_saveRecords', args: ['S20261219', [{ playerId: 'P2026-001', itemCode: 'bench', weight: '55', reps: '5' }]], token: t });
  assert.equal(r.ok, true);
  assert.equal(g.call('issueMyLoginCode').startsWith('登録コード'), true);
  assert.equal(JSON.parse(g.context.doGet().getContent()).ok, true);
});
