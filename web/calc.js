/**
 * 計算の共通関数（4章）。
 *
 * サーバー（GAS）と画面（ブラウザ）で同じ結果になるよう、全計算をこの1関数の中に閉じ込めている。
 * 画面側へは Index.html から buildCalc_.toString() でソースごと埋め込むため、
 * この関数の中から外側の変数・GASのサービスを参照してはいけない。
 * Node の単体テスト（test/calc.test.js）からも同じファイルを読み込む。
 */
function buildCalc_() {
  'use strict';

  // 浮動小数点の誤差で丸めがずれないための許容値（9-1）
  var EPS = 1e-9;

  var STATUS = {
    OK: 'ok',            // 代表値あり
    EXCLUDED: 'excluded', // 回数が多く推定対象外
    ABSENT: 'absent',     // 未実施理由あり
    NONE: 'none'          // 記録なし
  };

  var JUDGE = {
    UP: '増加',
    HOLD_FIRST: '据え置き（初回）',
    HOLD_DROP: '据え置き（低下）',
    HOLD: '据え置き',
    OVERRIDE: '上書き'
  };

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
    return isFinite(n) ? n : null;
  }

  /** 四捨五入（0.5ちょうどは切り上げ）。digits 桁 */
  function roundTo(x, digits) {
    if (!isNum(x)) return null;
    var p = Math.pow(10, digits || 0);
    var sign = x < 0 ? -1 : 1;
    return sign * Math.floor(Math.abs(x) * p + 0.5 + EPS) / p;
  }

  function round1(x) { return roundTo(x, 1); }
  function round2(x) { return roundTo(x, 2); }

  /** step 刻みに四捨五入 */
  function roundStep(x, step) {
    if (!isNum(x)) return null;
    if (!step) return x;
    return roundTo(Math.floor(x / step + 0.5 + EPS) * step, 4);
  }

  /** step 刻みに切り捨て */
  function floorStep(x, step) {
    if (!isNum(x)) return null;
    if (!step) return x;
    return roundTo(Math.floor(x / step + EPS) * step, 4);
  }

  function num(settings, key, fallback) {
    var v = settings ? toNum(settings[key]) : null;
    return v === null ? fallback : v;
  }

  // ---------- 4-1 推定1RM ----------

  function epley(w, r) { return w * (1 + r / 30); }
  function brzycki(w, r) { return w * 36 / (37 - r); }

  var FORMULAS = { Epley: epley, Brzycki: brzycki };

  /**
   * @return {{value:number|null, formula:string, excluded:boolean}}
   *   excluded=true は「回数が多いため推定対象外」
   */
  function estimate1RM(weight, reps, settings) {
    var w = toNum(weight);
    var r = toNum(reps);
    var formula = (settings && settings.formula) || 'Epley';
    if (!FORMULAS[formula]) formula = 'Epley';
    if (w === null || r === null || w <= 0 || r < 1) {
      return { value: null, formula: formula, excluded: false };
    }
    r = Math.round(r);
    var maxReps = num(settings, 'max_reps_for_estimate', 10);
    if (r > maxReps) return { value: null, formula: formula, excluded: true };
    if (r === 1) return { value: round1(w), formula: formula, excluded: false };
    return { value: round1(FORMULAS[formula](w, r)), formula: formula, excluded: false };
  }

  // ---------- 代表値 ----------

  /**
   * 同じ選手・測定日・項目の記録行から、その日の代表値を決める。
   * row: {valueType:'推定'|'実測', weight, reps, est, value, reason}
   * 単一値の項目は value、重量×回数の項目は 実測→weight / 推定→est を使う。
   */
  function representative(rows, inputType) {
    rows = rows || [];
    if (!rows.length) return { status: STATUS.NONE, value: null };
    var valid = [];
    var anyExcluded = false;
    var reason = '';
    rows.forEach(function (row) {
      if (row.reason) { reason = reason || row.reason; return; }
      if (inputType === '単一値') {
        var v = toNum(row.value);
        if (v !== null) valid.push({ value: v, valueType: '実測', row: row });
        return;
      }
      if (row.valueType === '実測') {
        var m = toNum(row.weight);
        if (m !== null) valid.push({ value: m, valueType: '実測', row: row });
        return;
      }
      var e = toNum(row.est);
      if (e !== null) valid.push({ value: e, valueType: '推定', row: row });
      else if (toNum(row.weight) !== null && toNum(row.reps) !== null) anyExcluded = true;
    });
    if (valid.length) {
      var measured = valid.filter(function (x) { return x.valueType === '実測'; });
      var pool = (inputType !== '単一値' && measured.length) ? measured : valid;
      var best = pool[0];
      pool.forEach(function (x) { if (x.value > best.value) best = x; });
      return { status: STATUS.OK, value: best.value, valueType: best.valueType, row: best.row };
    }
    if (anyExcluded) return { status: STATUS.EXCLUDED, value: null, row: rows[0] };
    if (reason) return { status: STATUS.ABSENT, value: null, reason: reason, row: rows[0] };
    return { status: STATUS.NONE, value: null };
  }

  // ---------- 4-2 BIG3合計・相対筋力・変化 ----------

  /**
   * reps: BIG3対象項目の代表値の配列（representative の戻り値）
   * @return {{total:number|null, okCount:number, itemCount:number, hasEstimate:boolean, label:string}}
   */
  function big3Total(reps) {
    var ok = reps.filter(function (r) { return r && r.status === STATUS.OK; });
    var hasEstimate = ok.some(function (r) { return r.valueType === '推定'; });
    if (!reps.length || ok.length < reps.length) {
      return {
        total: null, okCount: ok.length, itemCount: reps.length, hasEstimate: hasEstimate,
        label: ok.length ? ok.length + '種目のみ' : ''
      };
    }
    var sum = 0;
    ok.forEach(function (r) { sum += r.value; });
    return { total: round1(sum), okCount: ok.length, itemCount: reps.length, hasEstimate: hasEstimate, label: '' };
  }

  function relative(total, bodyWeight) {
    var t = toNum(total), bw = toNum(bodyWeight);
    if (t === null || bw === null || bw <= 0) return null;
    return round2(t / bw);
  }

  /** 変化量・変化率（%・小数1桁） */
  function change(current, base, digits) {
    var c = toNum(current), b = toNum(base);
    if (c === null || b === null) return null;
    var diff = roundTo(c - b, digits === undefined ? 1 : digits);
    var rate = b === 0 ? null : round1((c - b) / b * 100);
    return { diff: diff, rate: rate };
  }

  // ---------- 4-3 次回目標 ----------

  /**
   * @param o {current:number|null, previous:number|null, previousGoal:number|null,
   *           increment:number, settings:object}
   * current が null（今回未実施）のときは前回の採用目標を引き継ぐ。
   * @return {{auto:number|null, judgment:string, increment:number, carried:boolean}}
   */
  function proposeGoal(o) {
    var s = o.settings || {};
    var step = num(s, 'plate_step', 2.5);
    var capRate = num(s, 'increment_cap_rate', 0.05);
    var holdMode = s.goal_hold_mode || 'current_floor';
    var cur = toNum(o.current);
    var prev = toNum(o.previous);
    var prevGoal = toNum(o.previousGoal);

    if (cur === null) {
      return { auto: prevGoal, judgment: '', increment: 0, carried: true };
    }
    var holdValue = function () {
      if (holdMode === 'carry_previous_goal' && prevGoal !== null) return prevGoal;
      return floorStep(cur, step);
    };
    if (prev === null) {
      return { auto: holdValue(), judgment: JUDGE.HOLD_FIRST, increment: 0, carried: false };
    }
    if (cur < prev - EPS) {
      return { auto: holdValue(), judgment: JUDGE.HOLD_DROP, increment: 0, carried: false };
    }
    var inc = Math.min(toNum(o.increment) || 0, cur * capRate);
    inc = roundTo(inc, 2);
    var target = floorStep(cur + inc, step);
    if (target <= cur + EPS) {
      return { auto: target, judgment: JUDGE.HOLD, increment: inc, carried: false };
    }
    return { auto: target, judgment: JUDGE.UP, increment: inc, carried: false };
  }

  function adoptedGoal(auto, override) {
    var ov = toNum(override);
    return ov !== null ? ov : toNum(auto);
  }

  // ---------- 4-4 練習重量 ----------

  /**
   * cycle: [{n, pct, reps, sets}]（pct は 0.65 または 65 のどちらでも可）
   */
  function trainingPlan(max, cycle, settings) {
    var m = toNum(max);
    if (m === null) return [];
    var step = num(settings, 'plate_step', 2.5);
    var bar = num(settings, 'bar_weight', 20);
    return (cycle || []).map(function (c) {
      var pct = toNum(c.pct);
      if (pct > 1.5) pct = pct / 100;
      var w = roundStep(m * pct, step);
      var belowBar = w < bar;
      if (belowBar) w = bar;
      return { n: c.n, pct: pct, weight: w, reps: toNum(c.reps), sets: toNum(c.sets), belowBar: belowBar };
    });
  }

  // ---------- 7章 表示ルール ----------

  /**
   * 体重の変化を名簿の体重目標に照らして表示する。
   * @return {string} 目標方向 / 維持 / 目標と逆方向 / ''
   */
  function weightDirection(goalType, current, previous, settings) {
    var c = toNum(current), p = toNum(previous);
    if (c === null || p === null || !goalType) return '';
    var band = num(settings, 'maintain_band_rate', 0.02);
    var d = c - p;
    if (goalType === '維持') {
      return Math.abs(d) <= p * band + EPS ? '維持' : '';
    }
    if (goalType === '増量') return d > EPS ? '目標方向' : '';
    if (goalType === '減量') return d < -EPS ? '目標方向' : '';
    return '';
  }

  /** 差分を記号つきの事実表示にする（色は使わない） */
  function formatDiff(diff, unit) {
    var d = toNum(diff);
    if (d === null) return '';
    unit = unit || '';
    if (Math.abs(d) < EPS) return '±0' + unit;
    return (d > 0 ? '⇑+' : '⇓−') + trimNum(Math.abs(d)) + unit;
  }

  function trimNum(x, digits) {
    var n = toNum(x);
    if (n === null) return '';
    if (digits !== undefined) return n.toFixed(digits);
    return String(roundTo(n, 2));
  }

  /** 範囲外・前回比の変化が大きい値の確認（5章） */
  function needsConfirm(value, previous, lower, upper, settings) {
    var v = toNum(value);
    if (v === null) return '';
    var lo = toNum(lower), hi = toNum(upper);
    if ((lo !== null && v < lo) || (hi !== null && v > hi)) {
      return '入力範囲（' + (lo === null ? '' : lo) + '〜' + (hi === null ? '' : hi) + '）の外です';
    }
    var p = toNum(previous);
    var rate = num(settings, 'change_warn_rate', 0.15);
    if (p !== null && p > 0 && Math.abs(v - p) >= p * rate - EPS) {
      return '前回（' + trimNum(p) + '）から' + Math.round(Math.abs(v - p) / p * 100) + '%の変化です';
    }
    return '';
  }

  // ---------- 学年・日付 ----------

  /** 4月始まりの年度 */
  function fiscalYear(dateStr) {
    var d = parseDate(dateStr);
    var y = d.getFullYear();
    return d.getMonth() + 1 >= 4 ? y : y - 1;
  }

  function grade(entryYear, dateStr) {
    var ey = toNum(entryYear);
    if (ey === null) return null;
    return fiscalYear(dateStr) - ey + 1;
  }

  function parseDate(v) {
    if (v instanceof Date) return v;
    if (!v) return new Date();
    var m = String(v).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(v);
  }

  function daysBetween(a, b) {
    var da = parseDate(a), db = parseDate(b);
    var ua = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
    var ub = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
    return Math.round((ub - ua) / 86400000);
  }

  return {
    EPS: EPS,
    STATUS: STATUS,
    JUDGE: JUDGE,
    toNum: toNum,
    roundTo: roundTo,
    round1: round1,
    round2: round2,
    roundStep: roundStep,
    floorStep: floorStep,
    epley: epley,
    brzycki: brzycki,
    estimate1RM: estimate1RM,
    representative: representative,
    big3Total: big3Total,
    relative: relative,
    change: change,
    proposeGoal: proposeGoal,
    adoptedGoal: adoptedGoal,
    trainingPlan: trainingPlan,
    weightDirection: weightDirection,
    formatDiff: formatDiff,
    trimNum: trimNum,
    needsConfirm: needsConfirm,
    fiscalYear: fiscalYear,
    grade: grade,
    parseDate: parseDate,
    daysBetween: daysBetween
  };
}

var Calc = buildCalc_();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildCalc_: buildCalc_, Calc: Calc };
}
