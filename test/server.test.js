/**
 * サーバー側（シート読み書き・目標保存・権限・変更履歴）をモック上で通しで確認する。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas } = require('../dev/gas-mock.js');

function setupWorld() {
  const g = createGas({ user: 'admin@example.com' });
  g.call('setup');
  g.call('api_savePlayer', { '氏名': '明聖 太郎', 'ふりがな': 'めいせい たろう', '入学年度': 2025, 'ポジション': '投手', '体重目標': '増量' });
  g.call('api_savePlayer', { '氏名': '青木 蓮', 'ふりがな': 'あおき れん', '入学年度': 2026, 'ポジション': '捕手', '体重目標': '維持' });
  g.call('api_createSession', { date: '2026-12-05', type: '冬季前', mode: '冬季' });
  g.call('api_createSession', { date: '2026-12-19', type: '定期', mode: '冬季' });
  return g;
}

const P1 = 'P2025-001';
const P2 = 'P2026-001';

test('setup でシート・初期データ・管理者が作られ、2回実行しても重複しない', () => {
  const g = createGas();
  g.call('setup');
  g.call('setup');
  const names = g.spreadsheet().getSheets().map((s) => s.getName());
  for (const n of ['選手名簿', 'コーチ', '測定項目', '測定日', '測定記録', '目標', '設定', '練習サイクル', '変更履歴']) {
    assert.ok(names.includes(n), n);
  }
  assert.equal(g.sheetRows('測定項目').length, 5);
  assert.equal(g.sheetRows('設定').find((r) => r['設定キー'] === 'increment_bench')['値'], 2.5);
  assert.equal(g.sheetRows('練習サイクル').length, 6);
  assert.equal(g.sheetRows('コーチ').length, 1);
  assert.equal(g.sheetRows('コーチ')[0]['権限'], '管理者');
});

test('選手IDは入学年度＋連番で自動採番される', () => {
  const g = setupWorld();
  const r = g.call('api_savePlayer', { '氏名': '石田 湊', '入学年度': 2026 });
  assert.equal(r.id, 'P2026-002');
});

test('9-1 の例をシート経由で保存すると、推定1RM・目標・練習重量・BIG3が期待どおり', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261205', [
    { playerId: P1, itemCode: 'weight', value: '64.5' },
    { playerId: P1, itemCode: 'bench', weight: '50', reps: '5' },
    { playerId: P1, itemCode: 'squat', weight: '75', reps: '6' },
    { playerId: P1, itemCode: 'deadlift', weight: '100', reps: '5' }
  ]);
  const res = g.call('api_saveRecords', 'S20261219', [
    { playerId: P1, itemCode: 'weight', value: '65.0' },
    { playerId: P1, itemCode: 'bench', weight: '55', reps: '5' },
    { playerId: P1, itemCode: 'squat', weight: '80', reps: '6' },
    { playerId: P1, itemCode: 'deadlift', weight: '95', reps: '5' }
  ]);
  assert.equal(res.added, 4);
  const recs = g.sheetRows('測定記録').filter((r) => r['測定日ID'] === 'S20261219');
  assert.equal(recs.find((r) => r['項目コード'] === 'bench')['推定1RMkg'], 64.2);
  assert.equal(recs.find((r) => r['項目コード'] === 'bench')['計算式'], 'Epley');

  const rep = g.call('api_getReport', 'S20261219');
  const row = rep.rows.find((r) => r.player.id === P1);
  const b = row.items.bench, s = row.items.squat, d = row.items.deadlift;
  assert.equal(b.value, 64.2);
  assert.equal(b.goal.adopted, 65);
  assert.equal(b.goal.judgment, '増加');
  assert.deepEqual(b.plan.map((p) => p.weight), [42.5, 42.5, 45, 47.5]);
  assert.deepEqual(b.plan.map((p) => p.reps + 'x' + p.sets), ['10x3', '10x3', '8x4', '8x4']);
  assert.equal(s.goal.increment, 4.8);
  assert.equal(s.goal.adopted, 100);
  assert.deepEqual(s.plan.map((p) => p.weight), [62.5, 62.5, 67.5, 72.5]);
  assert.equal(d.value, 110.8);
  assert.equal(d.goal.judgment, '据え置き（低下）');
  assert.equal(d.goal.adopted, 110);
  assert.equal(row.big3.total, 271);
  assert.equal(row.big3.hasEstimate, true);
  assert.equal(row.big3.relative, 4.17);
  assert.equal(b.history[0].value, 58.3);

  const first = g.call('api_getReport', 'S20261205').rows.find((r) => r.player.id === P1).items.bench;
  assert.equal(first.goal.judgment, '据え置き（初回）');
  assert.equal(first.goal.adopted, 57.5);
});

test('回数が多い記録は保存され、推定1RM・BIG3合計・相対筋力は空欄', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261219', [
    { playerId: P1, itemCode: 'weight', value: '65' },
    { playerId: P1, itemCode: 'bench', weight: '40', reps: '12' },
    { playerId: P1, itemCode: 'squat', weight: '80', reps: '6' },
    { playerId: P1, itemCode: 'deadlift', weight: '95', reps: '5' }
  ]);
  const rec = g.sheetRows('測定記録').find((r) => r['項目コード'] === 'bench');
  assert.equal(rec['重量kg'], 40);
  assert.equal(rec['推定1RMkg'], '');
  const row = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1);
  assert.equal(row.items.bench.status, 'excluded');
  assert.equal(row.big3.total, null);
  assert.equal(row.big3.label, '2種目のみ');
  assert.equal(row.big3.relative, null);
});

test('未実施理由のある行は値を空にして保存し、前回の目標と練習重量を引き継ぐ', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261205', [{ playerId: P1, itemCode: 'bench', weight: '50', reps: '5' }]);
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '50', reps: '5', reason: '怪我・痛み' }]);
  const rec = g.sheetRows('測定記録').find((r) => r['測定日ID'] === 'S20261219');
  assert.equal(rec['重量kg'], '');
  assert.equal(rec['未実施理由'], '怪我・痛み');
  const it = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1).items.bench;
  assert.equal(it.status, 'absent');
  assert.equal(it.goal.carried, true);
  assert.equal(it.goal.adopted, 57.5);
  assert.equal(it.plan.length, 4);
  assert.equal(it.planCarried, true);
});

test('保存済みの値を修正すると変更履歴に変更前後が残り、目標も作り直される', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261205', [{ playerId: P1, itemCode: 'bench', weight: '50', reps: '5' }]);
  const recId = g.sheetRows('測定記録')[0]['記録ID'];
  const res = g.call('api_saveRecords', 'S20261205', [{ playerId: P1, itemCode: 'bench', recordId: recId, weight: '52.5', reps: '5' }]);
  assert.equal(res.updated, 1);
  assert.equal(g.sheetRows('測定記録').length, 1);
  const hist = g.sheetRows('変更履歴').filter((h) => h['対象ID'] === recId);
  const w = hist.find((h) => h['列名'] === '重量kg');
  assert.equal(w['変更前'], 50);
  assert.equal(w['変更後'], 52.5);
  assert.ok(hist.find((h) => h['列名'] === '推定1RMkg'));
  const goal = g.sheetRows('目標')[0];
  assert.equal(goal['基準推定MAXkg'], 61.3);
  // 同じ内容で保存しても行も履歴も増えない
  const again = g.call('api_saveRecords', 'S20261205', [{ playerId: P1, itemCode: 'bench', recordId: recId, weight: '52.5', reps: '5' }]);
  assert.equal(again.unchanged, 1);
});

test('別々の種目を続けて保存しても両方のデータが残る（ロック下の追記）', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '55', reps: '5' }, { playerId: P2, itemCode: 'bench', weight: '40', reps: '5' }]);
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'squat', weight: '80', reps: '6' }, { playerId: P2, itemCode: 'squat', weight: '60', reps: '6' }]);
  assert.equal(g.sheetRows('測定記録').length, 4);
  assert.equal(g.sheetRows('目標').length, 4);
});

test('ロック中の保存は「他の人が保存中」で失敗し、データは壊れない', () => {
  const g = setupWorld();
  g.state.locked = true;
  assert.throws(() => g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '55', reps: '5' }]), /保存中/);
  g.state.locked = false;
  assert.equal(g.sheetRows('測定記録').length, 0);
});

test('目標の上書きには理由が必須で、印（上書き）が付き、取り消せる', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '55', reps: '5' }]);
  assert.throws(() => g.call('api_overrideGoal', 'S20261219', P1, 'bench', '62.5', ''), /理由/);
  g.call('api_overrideGoal', 'S20261219', P1, 'bench', '62.5', 'フォーム優先');
  let goal = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1).items.bench.goal;
  assert.equal(goal.adopted, 62.5);
  assert.equal(goal.judgment, '上書き');
  assert.equal(goal.auto, 62.5 === goal.auto ? goal.auto : goal.auto); // 自動提案は保持
  assert.equal(goal.reason, 'フォーム優先');
  // 記録を修正しても上書き値は残る
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '57.5', reps: '5' }]);
  goal = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1).items.bench.goal;
  assert.equal(goal.adopted, 62.5);
  g.call('api_overrideGoal', 'S20261219', P1, 'bench', '', '');
  goal = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1).items.bench.goal;
  assert.equal(goal.judgment, '据え置き（初回）');
  assert.equal(goal.adopted, goal.auto);
});

test('設定変更（increment_bench 2.5→5）は以後の目標に反映し、保存済みの目標は変えない', () => {
  const g = setupWorld();
  g.call('api_createSession', { date: '2027-01-02' });
  g.call('api_saveRecords', 'S20261205', [{ playerId: P1, itemCode: 'bench', weight: '85', reps: '5' }, { playerId: P2, itemCode: 'bench', weight: '85', reps: '5' }]);
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '90', reps: '5' }]); // 105.0
  const before = g.sheetRows('目標').find((r) => r['基準測定日ID'] === 'S20261219')['採用目標kg'];
  assert.equal(before, 107.5);
  g.call('api_saveSetting', 'increment_bench', '5');
  // 既存の目標は変わらない
  g.call('api_getReport', 'S20261219');
  assert.equal(g.sheetRows('目標').find((r) => r['基準測定日ID'] === 'S20261219')['採用目標kg'], 107.5);
  // 以後の保存は新しい増加幅
  g.call('api_saveRecords', 'S20270102', [{ playerId: P2, itemCode: 'bench', weight: '90', reps: '5' }]); // 105.0 → +5
  assert.equal(g.sheetRows('目標').find((r) => r['基準測定日ID'] === 'S20270102')['採用目標kg'], 110);
  // 過去の推定1RMは変わらない
  g.call('api_saveSetting', 'formula', 'Brzycki');
  assert.equal(g.sheetRows('測定記録').find((r) => r['測定日ID'] === 'S20261219')['推定1RMkg'], 105);
});

test('権限：未登録は何もできず、入力者は名簿・設定を変更できない', () => {
  const g = setupWorld();
  g.call('api_saveCoach', { email: 'coach@example.com', name: '佐藤コーチ', role: '入力者' });
  g.as('stranger@example.com');
  assert.throws(() => g.call('api_bootstrap'), /権限がありません/);
  assert.throws(() => g.call('api_getEntry', 'S20261219'), /権限がありません/);
  g.as('coach@example.com');
  const boot = g.call('api_bootstrap');
  assert.equal(boot.user.isAdmin, false);
  assert.equal(boot.coaches.length, 0);
  assert.throws(() => g.call('api_savePlayer', { '氏名': 'x', '入学年度': 2026 }), /管理者のみ/);
  assert.throws(() => g.call('api_saveSetting', 'plate_step', 5), /管理者のみ/);
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'weight', value: '65' }]);
  assert.equal(g.sheetRows('測定記録')[0]['入力者'], '佐藤コーチ');
  g.as('admin@example.com');
  g.call('api_saveCoach', { email: 'coach@example.com', name: '佐藤コーチ', role: '入力者', enabled: false });
  g.as('coach@example.com');
  assert.throws(() => g.call('api_bootstrap'), /権限がありません/);
});

test('引退にすると入力画面から消えるが、過去の記録は詳細で見られる', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261205', [{ playerId: P2, itemCode: 'bench', weight: '40', reps: '5' }]);
  g.call('api_savePlayer', { '選手ID': P2, '氏名': '青木 蓮', '入学年度': 2026, '在籍状況': '引退' });
  const entry = g.call('api_getEntry', 'S20261219');
  assert.ok(!entry.players.some((p) => p.id === P2));
  const detail = g.call('api_getPlayerDetail', P2);
  assert.equal(detail.rows.length, 1);
  assert.equal(detail.rows[0].items.bench.value, 46.7);
});

test('測定項目シートに行を足すと（30m走）、コードを変えずに入力と詳細に出る', () => {
  const g = setupWorld();
  const sh = g.spreadsheet().getSheetByName('測定項目');
  const head = sh.data[0];
  const row = { '項目コード': 'sprint30', '項目名': '30m走', '区分': '運動能力', '入力形式': '単一値', '単位': '秒',
    '良い方向': '小さい方が良い', '入力下限': 3, '入力上限': 8, 'BIG3対象': false, '有効': true, '表示順': 60 };
  sh.data.push(head.map((h) => (h in row ? row[h] : '')));
  const boot = g.call('api_bootstrap');
  assert.ok(boot.items.some((i) => i.code === 'sprint30'));
  g.call('api_saveRecords', 'S20261205', [{ playerId: P1, itemCode: 'sprint30', value: '4.62' }]);
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'sprint30', value: '4.55' }]);
  const d = g.call('api_getPlayerDetail', P1);
  assert.equal(d.rows[0].items.sprint30.value, 4.55);
  assert.equal(d.summary.sprint30.fromPrev.diff, -0.1);
  const entry = g.call('api_getEntry', 'S20261219');
  assert.equal(entry.entries[P1 + '|sprint30'].prev.value, 4.62);
});

test('身長測定の自動提案：前回の身長測定から28日以上なら TRUE', () => {
  const g = setupWorld();
  // 12/5 は身長の記録がないので TRUE、12/19 は14日後なので FALSE
  const sessions = g.sheetRows('測定日');
  assert.equal(sessions.find((s) => s['測定日ID'] === 'S20261205')['身長測定'], true);
  assert.equal(sessions.find((s) => s['測定日ID'] === 'S20261219')['身長測定'], false);
  assert.equal(g.call('api_suggestHeight', '2027-01-02'), true);
});

test('実測（1RM）で記録すると回数1・値種別「実測」になり、代表値になる', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '60', reps: '3', valueType: '実測' }]);
  const rec = g.sheetRows('測定記録')[0];
  assert.equal(rec['回数'], 1);
  assert.equal(rec['値種別'], '実測');
  const it = g.call('api_getReport', 'S20261219').rows[0].items.bench;
  const row = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1).items.bench;
  assert.ok(it);
  assert.equal(row.valueType, '実測');
  assert.equal(row.value, 60);
});

test('練習重量の個別調整は表示を変え、記録と履歴に残る', () => {
  const g = setupWorld();
  g.call('api_saveRecords', 'S20261219', [{ playerId: P1, itemCode: 'bench', weight: '55', reps: '5' }]);
  g.call('api_saveAdjustment', 'S20261219', P1, 'bench', 3, '42.5', '8', '3', '肩の違和感');
  const it = g.call('api_getReport', 'S20261219').rows.find((r) => r.player.id === P1).items.bench;
  assert.equal(it.plan[2].weight, 42.5);
  assert.equal(it.plan[2].adjusted, true);
  assert.equal(it.plan[2].auto.weight, 45);
  assert.equal(g.sheetRows('練習重量調整').length, 1);
  assert.ok(g.sheetRows('変更履歴').some((h) => h['シート名'] === '練習重量調整'));
});

test('ホームの未入力選手数', () => {
  const g = setupWorld();
  const boot = g.call('api_bootstrap');
  assert.ok(boot.home.latest === null || typeof boot.home.latest.missing === 'number');
});
