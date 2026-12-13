/**
 * 受け入れ基準 9-1 の単体テスト。
 * GAS ではエディタから runCalcTests() を実行、Node では `npm test` で同じケースを実行する。
 */
function calcTestCases_(C) {
  var S = {
    formula: 'Epley', max_reps_for_estimate: 10,
    increment_bench: 2.5, increment_squat: 5, increment_deadlift: 5,
    increment_cap_rate: 0.05, plate_step: 2.5, bar_weight: 20,
    goal_hold_mode: 'current_floor', maintain_band_rate: 0.02, change_warn_rate: 0.15
  };
  var WINTER = [
    { n: 1, pct: 0.65, reps: 10, sets: 3 },
    { n: 2, pct: 0.65, reps: 10, sets: 3 },
    { n: 3, pct: 0.70, reps: 8, sets: 4 },
    { n: 4, pct: 0.75, reps: 8, sets: 4 }
  ];
  function eq(actual, expected, label) {
    if (actual !== expected) {
      throw new Error(label + ': expected ' + JSON.stringify(expected) + ' but got ' + JSON.stringify(actual));
    }
  }
  function est(w, r, s) { return C.estimate1RM(w, r, s || S).value; }
  function rep(w, r, s) {
    return C.representative([{ valueType: '推定', weight: w, reps: r, est: est(w, r, s) }], '重量×回数');
  }
  function weights(plan) { return plan.map(function (p) { return p.weight; }); }

  return [
    {
      name: 'ベンチ（増加）', run: function () {
        eq(est(50, 5), 58.3, '前回推定1RM');
        eq(est(55, 5), 64.2, '推定1RM');
        var g = C.proposeGoal({ current: 64.2, previous: 58.3, increment: S.increment_bench, settings: S });
        eq(g.auto, 65.0, '次回目標');
        eq(g.judgment, '増加', '判定');
        var p = C.trainingPlan(64.2, WINTER, S);
        eq(weights(p).join(','), '42.5,42.5,45,47.5', '練習重量');
        eq(p[0].reps + 'x' + p[0].sets, '10x3', '1回目 回数×セット');
        eq(p[2].reps + 'x' + p[2].sets, '8x4', '3回目 回数×セット');
      }
    },
    {
      name: 'スクワット（5%上限）', run: function () {
        eq(est(75, 6), 90.0, '前回推定1RM');
        eq(est(80, 6), 96.0, '推定1RM');
        var g = C.proposeGoal({ current: 96.0, previous: 90.0, increment: S.increment_squat, settings: S });
        eq(g.increment, 4.8, '増加幅');
        eq(g.auto, 100.0, '次回目標');
        eq(weights(C.trainingPlan(96.0, WINTER, S)).join(','), '62.5,62.5,67.5,72.5', '練習重量');
      }
    },
    {
      name: 'デッドリフト（低下）', run: function () {
        eq(est(100, 5), 116.7, '前回推定1RM');
        eq(est(95, 5), 110.8, '推定1RM');
        var g = C.proposeGoal({ current: 110.8, previous: 116.7, increment: S.increment_deadlift, settings: S });
        eq(g.judgment, '据え置き（低下）', '判定');
        eq(g.auto, 110.0, '次回目標');
      }
    },
    {
      name: 'BIG3合計・相対筋力', run: function () {
        var t = C.big3Total([rep(55, 5), rep(80, 6), rep(95, 5)]);
        eq(t.total, 271.0, 'BIG3合計');
        eq(t.hasEstimate, true, '推定を含む');
        eq(C.relative(t.total, 65.0), 4.17, '相対筋力');
      }
    },
    {
      name: '初回', run: function () {
        eq(est(50, 5), 58.3, '推定1RM');
        var g = C.proposeGoal({ current: 58.3, previous: null, increment: S.increment_bench, settings: S });
        eq(g.judgment, '据え置き（初回）', '判定');
        eq(g.auto, 57.5, '次回目標');
      }
    },
    {
      name: '推定MAXが小さい', run: function () {
        eq(est(30, 5), 35.0, '推定1RM');
        var g = C.proposeGoal({ current: 35.0, previous: 33.3, increment: S.increment_bench, settings: S });
        eq(g.increment, 1.75, '増加幅');
        eq(g.auto, 35.0, '次回目標');
        eq(g.judgment, '据え置き', '判定');
      }
    },
    {
      name: '回数が多い', run: function () {
        var r = C.estimate1RM(40, 12, S);
        eq(r.value, null, '推定1RM');
        eq(r.excluded, true, '推定対象外');
        var bench = rep(40, 12);
        eq(bench.status, 'excluded', '代表値の状態');
        var t = C.big3Total([bench, rep(80, 6), rep(95, 5)]);
        eq(t.total, null, 'BIG3合計');
        eq(t.label, '2種目のみ', '表示');
        eq(C.relative(t.total, 65.0), null, '相対筋力');
      }
    },
    {
      name: 'バー重量未満', run: function () {
        var p = C.trainingPlan(25.0, [{ n: 1, pct: 0.65, reps: 10, sets: 3 }], S);
        eq(p[0].weight, 20, '練習重量');
        eq(p[0].belowBar, true, 'バー重量で置き換え');
      }
    },
    {
      name: '1回の記録', run: function () {
        eq(est(60, 1), 60.0, '推定1RM');
        var r = rep(60, 1);
        eq(r.valueType, '推定', '値種別');
      }
    },
    {
      name: '設定変更（increment_bench 2.5→5）', run: function () {
        // 変更前に保存した目標（推定MAX 100 → +2.5）
        var saved = C.proposeGoal({ current: 100, previous: 95, increment: S.increment_bench, settings: S }).auto;
        var S2 = {};
        Object.keys(S).forEach(function (k) { S2[k] = S[k]; });
        S2.increment_bench = 5;
        var g = C.proposeGoal({ current: 100, previous: 95, increment: S2.increment_bench, settings: S2 });
        eq(g.auto, 105, '以後の目標に増加幅5kgが反映');
        eq(saved, 102.5, '過去の保存値は変わらない');
        // 推定MAXが小さい選手では 5% 上限が効く（64.2 + 3.21 = 67.41 → 65.0）
        var g2 = C.proposeGoal({ current: 64.2, previous: 58.3, increment: S2.increment_bench, settings: S2 });
        eq(g2.auto, 65.0, '5%上限');
        // 保存済み値が変わらないことはサーバー側テスト（dev/smoke.js）でも確認する
      }
    },
    {
      name: '補助：実測と推定が両方ある日は実測が代表値', run: function () {
        var r = C.representative([
          { valueType: '推定', weight: 60, reps: 5, est: 70 },
          { valueType: '実測', weight: 65, reps: 1, est: 65 }
        ], '重量×回数');
        eq(r.value, 65, '代表値');
        eq(r.valueType, '実測', '値種別');
      }
    },
    {
      name: '補助：複数セットは推定1RMが最も高い行', run: function () {
        var r = C.representative([
          { valueType: '推定', weight: 50, reps: 5, est: 58.3 },
          { valueType: '推定', weight: 55, reps: 5, est: 64.2 }
        ], '重量×回数');
        eq(r.value, 64.2, '代表値');
      }
    },
    {
      name: '補助：未実施は前回の採用目標を引き継ぐ', run: function () {
        var g = C.proposeGoal({ current: null, previous: 58.3, previousGoal: 60, increment: 2.5, settings: S });
        eq(g.auto, 60, '引き継ぎ');
        eq(g.carried, true, '引き継ぎフラグ');
      }
    },
    {
      name: '補助：据え置きを前回目標の引き継ぎに切り替え', run: function () {
        var S3 = { goal_hold_mode: 'carry_previous_goal', plate_step: 2.5, increment_cap_rate: 0.05 };
        var g = C.proposeGoal({ current: 110.8, previous: 116.7, previousGoal: 120, increment: 5, settings: S3 });
        eq(g.auto, 120, '前回目標');
      }
    },
    {
      name: '補助：Brzycki式', run: function () {
        eq(C.estimate1RM(100, 5, { formula: 'Brzycki' }).value, 112.5, 'Brzycki');
      }
    },
    {
      name: '補助：体重の目標方向', run: function () {
        eq(C.weightDirection('増量', 66, 65, S), '目標方向', '増量');
        eq(C.weightDirection('減量', 66, 65, S), '', '減量で増えた');
        eq(C.weightDirection('維持', 66.3, 65, S), '維持', '維持±2%');
        eq(C.weightDirection('維持', 66.4, 65, S), '', '維持の幅外');
      }
    },
    {
      name: '補助：入力確認', run: function () {
        eq(C.needsConfirm(6.5, null, 30, 150, S) !== '', true, '体重6.5kg');
        eq(C.needsConfirm(58, 50, 20, 300, S) !== '', true, '前回比+16%');
        eq(C.needsConfirm(55, 50, 20, 300, S), '', '前回比+10%');
      }
    },
    {
      name: '補助：学年（4月で繰り上がる）', run: function () {
        eq(C.grade(2026, '2027-03-31'), 1, '3月は1年');
        eq(C.grade(2026, '2027-04-01'), 2, '4月から2年');
      }
    }
  ];
}

/** GAS エディタから実行する。失敗があれば例外を投げる */
function runCalcTests() {
  var cases = calcTestCases_(Calc);
  var failed = [];
  cases.forEach(function (c) {
    try { c.run(); } catch (e) { failed.push(c.name + ' — ' + e.message); }
  });
  var msg = (cases.length - failed.length) + '/' + cases.length + ' 件成功';
  if (failed.length) throw new Error(msg + '\n' + failed.join('\n'));
  Logger.log(msg);
  return msg;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { calcTestCases_: calcTestCases_ };
}
