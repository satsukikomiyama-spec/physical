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
  const r = g.post({ fn: 'api_saveCoach', args: [{ email: 'coach@example.com', name: '佐藤', role: '入力者', codeKind: '閲覧可' }], token: admin });
  assert.equal(r.ok, true);
  assert.equal(r.result.login.kind, '閲覧可');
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
  g.post({ fn: 'api_savePlayer', args: [{ '氏名': '山田 太郎', '入学年度': 2026 }], token: admin });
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

function jstDay(offset) {
  const d = new Date(Date.now() + 9 * 3600 * 1000 + offset * 86400000);
  return d.toISOString().slice(0, 10);
}
const OLD_DAY = jstDay(-45), RECENT_DAY = jstDay(-1), NEW_DAY = jstDay(0);
const sid = (d) => 'S' + d.replace(/-/g, '');

function withRecords(g, admin) {
  g.post({ fn: 'api_savePlayer', args: [{ '氏名': '岩崎', '入学年度': 2025, '備考': '右肩に注意' }], token: admin });
  const pid = g.post({ fn: 'api_bootstrap', token: admin }).result.players[0].id;
  for (const [date, w] of [[OLD_DAY, '100'], [RECENT_DAY, '105']]) {
    const s = g.post({ fn: 'api_createSession', args: [{ date, height: false }], token: admin }).result;
    const r = g.post({ fn: 'api_saveRecords', args: [s.id, [{ playerId: pid, itemCode: 'squat', weight: w, reps: '1', valueType: '実測' }]], token: admin });
    assert.equal(r.ok, true, r.error);
  }
  return pid;
}

test('入力専用の端末（個人のスマホ）は入力だけでき、一覧・グラフ・過去の記録は受け取れない', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const pid = withRecords(g, admin);
  // 新しいコーチの登録コードは、指定しなければ入力専用
  const coach = g.post({ fn: 'api_saveCoach', args: [{ email: 'c@example.com', name: 'C', role: '入力者' }], token: admin }).result.login;
  assert.equal(coach.kind, '入力専用');
  const login = g.post({ fn: 'login', args: ['c@example.com', coach.code, 'iPhone'] });
  assert.equal(login.result.inputOnly, true);
  const t = login.result.token;
  assert.equal(g.sheetRows('端末').filter((d) => d['メールアドレス'] === 'c@example.com')[0]['種別'], '入力専用');

  const boot = g.post({ fn: 'api_bootstrap', token: t }).result;
  assert.equal(boot.user.inputOnly, true);
  assert.equal(boot.players[0].name, '岩崎');
  assert.equal(boot.players[0].note, undefined);
  assert.deepEqual(boot.cycles, []);
  const entry = g.post({ fn: 'api_getEntry', args: [sid(RECENT_DAY)], token: t }).result;
  assert.equal(entry.entries[pid + '|squat'].prev, null);
  assert.equal(entry.entries[pid + '|squat'].records.length, 1);
  assert.equal(entry.players[0].note, undefined);
  // 前の測定日（この日に記録がない人の前回値）も渡らない
  const s3 = g.post({ fn: 'api_createSession', args: [{ date: NEW_DAY, height: false }], token: t });
  assert.equal(s3.ok, true);
  const e3 = g.post({ fn: 'api_getEntry', args: [sid(NEW_DAY)], token: t }).result;
  assert.equal(e3.entries[pid + '|squat'], undefined);
  const saved = g.post({ fn: 'api_saveRecords', args: [sid(NEW_DAY), [{ playerId: pid, itemCode: 'squat', weight: '110', reps: '1', valueType: '実測' }]], token: t });
  assert.equal(saved.ok, true, saved.error);
  for (const fn of ['api_getPlayerDetail', 'api_getHistory', 'api_overrideGoal', 'api_savePlayer']) {
    const r = g.post({ fn, args: [sid(NEW_DAY)], token: t });
    assert.equal(r.ok, false, fn);
    assert.equal(r.code, 'INPUT_ONLY', fn);
  }
  // 閲覧可の端末（iPad）では前回値が見える
  const full = g.post({ fn: 'api_getEntry', args: [sid(RECENT_DAY)], token: admin }).result;
  assert.equal(full.entries[pid + '|squat'].prev.value, 100);
});

test('管理者でも入力専用の端末では管理者の操作ができない', () => {
  const g = world();
  const t = g.loginAs('admin@example.com', '入力専用');
  const boot = g.post({ fn: 'api_bootstrap', token: t }).result;
  assert.equal(boot.user.isAdmin, false);
  assert.deepEqual(boot.coaches, []);
  assert.equal(g.post({ fn: 'api_issueLoginCode', args: ['admin@example.com'], token: t }).code, 'INPUT_ONLY');
});

test('列が足りない古いシートでも、入力専用のコード発行・ログインができる（列は自動で追加）', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  for (const [name, col] of [['端末', '種別'], ['コーチ', '登録コード種別']]) {
    const sh = g.spreadsheet().getSheetByName(name);
    const i = sh.data[0].indexOf(col);
    sh.data.forEach((line) => line.splice(i, 1));
  }
  const c = g.post({ fn: 'api_saveCoach', args: [{ email: 'old@example.com', name: 'O', role: '入力者' }], token: admin }).result.login;
  const login = g.post({ fn: 'login', args: ['old@example.com', c.code, 'iPhone'] });
  assert.equal(login.result.inputOnly, true);
  assert.equal(g.post({ fn: 'api_getPlayerDetail', args: ['x'], token: login.result.token }).code, 'INPUT_ONLY');
  // 前からある端末（種別が空）は閲覧可のまま
  assert.equal(g.post({ fn: 'api_bootstrap', token: admin }).result.user.isAdmin, true);
});

test('入力専用の端末では、14日より前の測定日は開けず一覧にも出ない', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const pid = withRecords(g, admin);
  const today = g.call('today_');
  const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 3);
  const recent = d.toISOString().slice(0, 10);
  g.post({ fn: 'api_createSession', args: [{ date: recent, height: false }], token: admin });
  const t = g.loginAs('admin@example.com', '入力専用');
  const boot = g.post({ fn: 'api_bootstrap', token: t }).result;
  const c = new Date(today + 'T00:00:00Z'); c.setUTCDate(c.getUTCDate() - 14);
  const cutoff = c.toISOString().slice(0, 10);
  assert.deepEqual(boot.sessions.map((s) => s.date).filter((x) => x < cutoff), []);
  assert.ok(!boot.sessions.some((s) => s.date === OLD_DAY));
  assert.ok(boot.sessions.some((s) => s.date === recent));
  const old = g.post({ fn: 'api_getEntry', args: [sid(OLD_DAY)], token: t });
  assert.equal(old.code, 'INPUT_ONLY');
  const oldSave = g.post({ fn: 'api_saveRecords', args: [sid(OLD_DAY), [{ playerId: pid, itemCode: 'squat', weight: '1', reps: '1', valueType: '実測' }]], token: t });
  assert.equal(oldSave.code, 'INPUT_ONLY');
  assert.equal(g.post({ fn: 'api_getEntry', args: ['S' + recent.replace(/-/g, '')], token: t }).ok, true);
});

test('別のプロジェクトから、スプレッドシートのリンクを SPREADSHEET_ID に入れてつなぎ直せる（記録も端末もそのまま）', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  withRecords(g, admin);
  const id = g.state.props.SPREADSHEET_ID;
  // 新しいプロジェクト：プロパティにリンクを入れて setup
  g.state.props.SPREADSHEET_ID = 'https://docs.google.com/spreadsheets/d/' + id + '/edit?usp=sharing';
  const msg = g.call('setup');
  assert.doesNotMatch(msg, /登録コード/);
  assert.equal(g.state.props.SPREADSHEET_ID, id);
  const boot = g.post({ fn: 'api_bootstrap', token: admin });
  assert.equal(boot.ok, true);
  assert.equal(boot.result.players.length, 1);
  assert.equal(g.sheetRows('測定記録').length, 2);
});

function inputCoach(g, admin) {
  const c = g.post({ fn: 'api_saveCoach', args: [{ email: 'c@example.com', name: 'C', role: '入力者' }], token: admin }).result.login;
  return g.post({ fn: 'login', args: ['c@example.com', c.code, 'iPhone'] }).result.token;
}

test('入力専用の端末でも目標・練習重量は見られるが、体重・過去の記録・相対筋力は渡らない', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const pid = withRecords(g, admin);
  g.post({ fn: 'api_saveRecords', args: [sid(RECENT_DAY), [{ playerId: pid, itemCode: 'weight', value: '72' }]], token: admin });
  const t = inputCoach(g, admin);
  const boot = g.post({ fn: 'api_bootstrap', token: t }).result;
  assert.equal(boot.home.report.id, sid(RECENT_DAY));
  const r = g.post({ fn: 'api_getReport', args: [sid(RECENT_DAY)], token: t });
  assert.equal(r.ok, true, r.error);
  const row = r.result.rows.find((x) => x.player.id === pid);
  assert.equal(r.result.inputOnly, true);
  assert.equal(row.weight.status, 'hidden');
  assert.equal(row.weight.value, undefined);
  assert.equal(row.player.note, undefined);
  assert.equal(row.big3.relative, null);
  const sq = row.items.squat;
  assert.deepEqual(sq.history, []);
  assert.ok(sq.goal.adopted > 0);
  assert.equal(sq.plan.length, 4);
  assert.ok(sq.plan[0].weight >= 20);
  // 閲覧可の端末では体重・過去の記録が見える
  const full = g.post({ fn: 'api_getReport', args: [sid(RECENT_DAY)], token: admin }).result.rows.find((x) => x.player.id === pid);
  assert.equal(full.weight.value, 72);
  assert.equal(full.items.squat.history.length, 1);
  // 14日より前で、今の基準でもない測定日は開けない
  assert.equal(g.post({ fn: 'api_getReport', args: [sid(OLD_DAY)], token: t }).code, 'INPUT_ONLY');
  // 上書き・調整はできない
  assert.equal(g.post({ fn: 'api_saveAdjustment', args: [sid(RECENT_DAY), pid, 'squat', 1, '50', '5', '3', ''], token: t }).code, 'INPUT_ONLY');
});

test('練習の何回目が終わったかを記録・取り消しでき、目標・練習重量に出る', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  const pid = withRecords(g, admin);
  const t = inputCoach(g, admin);
  // 古いシート（練習実施のシートがない）でも自動で作られる
  const ss = g.spreadsheet();
  ss.sheets = ss.sheets.filter((s) => s.name !== '練習実施');
  for (const n of [1, 2]) {
    const r = g.post({ fn: 'api_markPractice', args: [sid(RECENT_DAY), pid, 'squat', n, true], token: t });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.done.date, g.call('today_'));
  }
  // 2回押しても1件
  g.post({ fn: 'api_markPractice', args: [sid(RECENT_DAY), pid, 'squat', 2, true], token: t });
  assert.equal(g.sheetRows('練習実施').length, 2);
  let plan = g.post({ fn: 'api_getReport', args: [sid(RECENT_DAY)], token: admin }).result.rows.find((x) => x.player.id === pid).items.squat.plan;
  assert.deepEqual(plan.map((pl) => !!pl.done), [true, true, false, false]);
  assert.equal(plan[0].done.by, g.sheetRows('練習実施')[0]['入力者']);
  // ほかの種目には付かない
  const bench = g.post({ fn: 'api_getReport', args: [sid(RECENT_DAY)], token: t }).result.rows.find((x) => x.player.id === pid).items.bench.plan;
  assert.ok(bench.every((pl) => !pl.done));
  // 取り消し
  g.post({ fn: 'api_markPractice', args: [sid(RECENT_DAY), pid, 'squat', 2, false], token: t });
  plan = g.post({ fn: 'api_getReport', args: [sid(RECENT_DAY)], token: t }).result.rows.find((x) => x.player.id === pid).items.squat.plan;
  assert.deepEqual(plan.map((pl) => !!pl.done), [true, false, false, false]);
  // おかしな回目・種目は断る
  assert.equal(g.post({ fn: 'api_markPractice', args: [sid(RECENT_DAY), pid, 'squat', 9, true], token: t }).ok, false);
  assert.equal(g.post({ fn: 'api_markPractice', args: [sid(RECENT_DAY), pid, 'weight', 1, true], token: t }).ok, false);
  // 新しい測定日には引き継がない（その測定日からの練習として数える）
  const s3 = g.post({ fn: 'api_createSession', args: [{ date: NEW_DAY, height: false }], token: admin }).result;
  g.post({ fn: 'api_saveRecords', args: [s3.id, [{ playerId: pid, itemCode: 'squat', weight: '110', reps: '1', valueType: '実測' }]], token: admin });
  const p3 = g.post({ fn: 'api_getReport', args: [s3.id], token: admin }).result.rows.find((x) => x.player.id === pid).items.squat.plan;
  assert.ok(p3.every((pl) => !pl.done));
});

test('入力専用の端末でも、今の練習の基準の測定日は14日より前でも見られる', () => {
  const g = world();
  const admin = g.loginAs('admin@example.com');
  g.post({ fn: 'api_savePlayer', args: [{ '氏名': '岩崎', '入学年度': 2025 }], token: admin });
  const pid = g.post({ fn: 'api_bootstrap', token: admin }).result.players[0].id;
  const s = g.post({ fn: 'api_createSession', args: [{ date: OLD_DAY, height: false }], token: admin }).result;
  g.post({ fn: 'api_saveRecords', args: [s.id, [{ playerId: pid, itemCode: 'squat', weight: '100', reps: '1', valueType: '実測' }]], token: admin });
  const t = inputCoach(g, admin);
  const boot = g.post({ fn: 'api_bootstrap', token: t }).result;
  assert.deepEqual(boot.sessions, []);
  assert.equal(boot.home.report.id, s.id);
  assert.equal(g.post({ fn: 'api_getReport', args: [s.id], token: t }).ok, true);
  assert.equal(g.post({ fn: 'api_markPractice', args: [s.id, pid, 'squat', 1, true], token: t }).ok, true);
  assert.equal(g.post({ fn: 'api_getEntry', args: [s.id], token: t }).code, 'INPUT_ONLY');
});
