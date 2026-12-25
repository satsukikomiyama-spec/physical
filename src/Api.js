/**
 * 画面（google.script.run）から呼ぶ関数。名前が api_ で始まるものが公開関数。
 * すべての計算は Calc（Calc.js）を通す。
 */
var WEIGHT_CODE = 'weight';
var HEIGHT_CODE = 'height';

// ======================================================================
// 読み込みと共通の組み立て
// ======================================================================

function settingsMap_() {
  var s = {};
  rows_(SHEETS.SETTINGS).forEach(function (r) {
    var key = String(r['設定キー']).trim();
    if (!key) return;
    var v = r['値'];
    s[key] = (v !== '' && !isNaN(Number(v)) && typeof v !== 'boolean') ? Number(v) : v;
  });
  return s;
}

function items_(includeDisabled) {
  return rows_(SHEETS.ITEMS)
    .filter(function (r) { return r['項目コード'] && (includeDisabled || bool_(r['有効'])); })
    .map(function (r) {
      return {
        code: String(r['項目コード']), name: String(r['項目名']), category: r['区分'],
        inputType: r['入力形式'] === '重量×回数' ? '重量×回数' : '単一値', unit: r['単位'],
        better: r['良い方向'], lower: Calc.toNum(r['入力下限']), upper: Calc.toNum(r['入力上限']),
        big3: bool_(r['BIG3対象']), enabled: bool_(r['有効']), order: Calc.toNum(r['表示順']) || 999,
        note: r['備考'] || '', minSpan: Calc.toNum(r['グラフ最小幅'])
      };
    })
    .sort(function (a, b) { return a.order - b.order; });
}

function cycles_() {
  return rows_(SHEETS.CYCLES)
    .filter(function (r) { return r['モード'] !== ''; })
    .map(function (r) {
      return { mode: String(r['モード']), n: Calc.toNum(r['回目']), pct: Calc.toNum(r['割合']),
        reps: Calc.toNum(r['回数']), sets: Calc.toNum(r['セット数']) };
    })
    .sort(function (a, b) { return a.mode === b.mode ? a.n - b.n : (a.mode < b.mode ? -1 : 1); });
}

function cycleFor_(cycles, mode) {
  var m = String(mode || '').replace(/（.*）/, '');
  return cycles.filter(function (c) { return c.mode === m; });
}

function playerView_(r, refDate) {
  return {
    id: String(r['選手ID']), name: r['氏名'], kana: r['ふりがな'], entryYear: Calc.toNum(r['入学年度']),
    grade: Calc.grade(r['入学年度'], refDate), status: r['在籍状況'] || '在籍', position: r['ポジション'],
    subPosition: r['サブポジション'], batting: r['投打'], weightGoal: r['体重目標'],
    targetWeight: Calc.toNum(r['目標体重kg']), note: r['備考']
  };
}

/** 学年が上の順 → ふりがな順 */
function sortPlayers_(list) {
  return list.sort(function (a, b) {
    if ((b.grade || 0) !== (a.grade || 0)) return (b.grade || 0) - (a.grade || 0);
    return String(a.kana || '').localeCompare(String(b.kana || ''), 'ja');
  });
}

function sessionView_(r) {
  return {
    id: String(r['測定日ID']), date: String(r['測定日']), type: r['区分'], height: bool_(r['身長測定']),
    mode: r['練習モード'] || '冬季', conditions: r['実施条件'] || '', createdBy: r['作成者']
  };
}

function sessionsAsc_() {
  return rows_(SHEETS.SESSIONS).filter(function (r) { return r['測定日ID']; }).map(sessionView_)
    .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
}

function recordView_(r) {
  return {
    id: String(r['記録ID']), sessionId: String(r['測定日ID']), playerId: String(r['選手ID']),
    itemCode: String(r['項目コード']), value: Calc.toNum(r['値']), weight: Calc.toNum(r['重量kg']),
    reps: Calc.toNum(r['回数']), valueType: r['値種別'] || '推定', est: Calc.toNum(r['推定1RMkg']),
    formula: r['計算式'], form: r['フォーム条件'] || '', aids: r['補助具'] || '', reason: r['未実施理由'] || '',
    note: r['備考'] || '', inputBy: r['入力者'], updatedAt: r['更新日時'] || r['入力日時']
  };
}

/**
 * 計算に必要なデータを1回で読み込む。
 */
function loadCtx_() {
  var ctx = {
    settings: settingsMap_(),
    items: items_(true),
    sessions: sessionsAsc_(),
    cycles: cycles_(),
    today: today_()
  };
  ctx.itemByCode = {};
  ctx.items.forEach(function (it) { ctx.itemByCode[it.code] = it; });
  ctx.sessionIndex = {};
  ctx.sessions.forEach(function (s, i) { ctx.sessionIndex[s.id] = i; });
  ctx.players = rows_(SHEETS.PLAYERS).filter(function (r) { return r['選手ID']; })
    .map(function (r) { return playerView_(r, ctx.today); });
  ctx.playerById = {};
  ctx.players.forEach(function (p) { ctx.playerById[p.id] = p; });

  ctx.records = {};
  rows_(SHEETS.RECORDS).forEach(function (r) {
    if (!r['記録ID']) return;
    var rec = recordView_(r);
    rec._row = r._row;
    var key = rec.sessionId + '|' + rec.playerId + '|' + rec.itemCode;
    (ctx.records[key] = ctx.records[key] || []).push(rec);
  });

  ctx.goals = {};
  rows_(SHEETS.GOALS).forEach(function (r) {
    if (!r['目標ID']) return;
    var key = r['基準測定日ID'] + '|' + r['選手ID'] + '|' + r['項目コード'];
    ctx.goals[key] = {
      id: String(r['目標ID']), _row: r._row, base: Calc.toNum(r['基準推定MAXkg']),
      auto: Calc.toNum(r['自動提案目標kg']), override: Calc.toNum(r['上書き目標kg']),
      adopted: Calc.toNum(r['採用目標kg']), judgment: r['判定'], autoJudgment: r['自動判定'] || r['判定'],
      increment: Calc.toNum(r['増加幅kg']), reason: r['上書き理由'] || '', overrideBy: r['上書き者'] || ''
    };
  });

  ctx.adjust = {};
  rows_(SHEETS.ADJUST).forEach(function (r) {
    if (!r['測定日ID']) return;
    var key = r['測定日ID'] + '|' + r['選手ID'] + '|' + r['項目コード'] + '|' + r['回目'];
    ctx.adjust[key] = {
      weight: Calc.toNum(r['重量kg']), reps: Calc.toNum(r['回数']), sets: Calc.toNum(r['セット数']),
      reason: r['理由'] || '', by: r['入力者'] || '', _row: r._row
    };
  });

  ctx.practice = {};
  rows_(SHEETS.PRACTICE).forEach(function (r) {
    if (!r['測定日ID']) return;
    var key = r['測定日ID'] + '|' + r['選手ID'] + '|' + r['項目コード'] + '|' + r['回目'];
    ctx.practice[key] = { date: String(r['実施日'] || ''), by: r['入力者'] || '', _row: r._row };
  });
  return ctx;
}

function recordsOf_(ctx, sessionId, playerId, code) {
  return ctx.records[sessionId + '|' + playerId + '|' + code] || [];
}

function repOf_(ctx, sessionId, playerId, code) {
  var item = ctx.itemByCode[code];
  var rows = recordsOf_(ctx, sessionId, playerId, code);
  return Calc.representative(rows, item ? item.inputType : '単一値');
}

/** sessionId より前の測定日で、代表値がある直近の記録 */
function prevRep_(ctx, sessionId, playerId, code, skip) {
  var idx = ctx.sessionIndex[sessionId];
  if (idx === undefined) idx = ctx.sessions.length;
  var found = 0;
  for (var i = idx - 1; i >= 0; i--) {
    var rep = repOf_(ctx, ctx.sessions[i].id, playerId, code);
    if (rep.status === Calc.STATUS.OK) {
      if (found === (skip || 0)) return { session: ctx.sessions[i], rep: rep };
      found++;
    }
  }
  return null;
}

/** sessionId より前の測定日の、直近の採用目標 */
function prevGoal_(ctx, sessionId, playerId, code) {
  var idx = ctx.sessionIndex[sessionId];
  for (var i = idx - 1; i >= 0; i--) {
    var g = ctx.goals[ctx.sessions[i].id + '|' + playerId + '|' + code];
    if (g && g.adopted !== null) return { session: ctx.sessions[i], goal: g };
  }
  return null;
}

function big3Items_(ctx) {
  return ctx.items.filter(function (it) { return it.big3 && it.enabled; });
}

function big3Of_(ctx, sessionId, playerId) {
  var reps = big3Items_(ctx).map(function (it) { return repOf_(ctx, sessionId, playerId, it.code); });
  var total = Calc.big3Total(reps);
  var w = repOf_(ctx, sessionId, playerId, WEIGHT_CODE);
  total.bodyWeight = w.status === Calc.STATUS.OK ? w.value : null;
  total.relative = Calc.relative(total.total, total.bodyWeight);
  return total;
}

function incrementFor_(settings, code) {
  var v = Calc.toNum(settings['increment_' + code]);
  return v === null ? 0 : v;
}

// ======================================================================
// 目標の保存（4-3）
// ======================================================================

/**
 * 測定記録の保存時に、その測定日の目標を作り直す（上書き値は残す）。
 * 設定の変更は以後の計算から反映し、保存済みの目標は記録を修正しない限り変わらない。
 */
function upsertGoal_(ctx, sessionId, playerId, code, actor) {
  var key = sessionId + '|' + playerId + '|' + code;
  var existing = ctx.goals[key];
  var rep = repOf_(ctx, sessionId, playerId, code);
  if (rep.status !== Calc.STATUS.OK) {
    // 今回未実施・推定対象外：目標は前回の採用目標を引き継いで表示する（保存しない）
    if (existing) {
      logChanges_(SHEETS.GOALS, existing.id, { '採用目標kg': existing.adopted }, { '採用目標kg': '（削除：今回の記録なし）' }, actor);
      sheet_(SHEETS.GOALS).deleteRow(existing._row);
      invalidate_(SHEETS.GOALS);
      delete ctx.goals[key];
      // 行番号がずれるので読み直す
      reloadGoals_(ctx);
    }
    return null;
  }
  var prev = prevRep_(ctx, sessionId, playerId, code);
  var pg = prevGoal_(ctx, sessionId, playerId, code);
  var g = Calc.proposeGoal({
    current: rep.value, previous: prev ? prev.rep.value : null, previousGoal: pg ? pg.goal.adopted : null,
    increment: incrementFor_(ctx.settings, code), settings: ctx.settings
  });
  var override = existing ? existing.override : null;
  var values = {
    '基準推定MAXkg': rep.value, '自動提案目標kg': g.auto, '採用目標kg': Calc.adoptedGoal(g.auto, override),
    '判定': override !== null ? Calc.JUDGE.OVERRIDE : g.judgment, '自動判定': g.judgment,
    '増加幅kg': g.increment, '更新日時': now_()
  };
  if (existing) {
    var before = { '基準推定MAXkg': existing.base, '自動提案目標kg': existing.auto, '採用目標kg': existing.adopted,
      '判定': existing.judgment, '自動判定': existing.autoJudgment, '増加幅kg': existing.increment };
    updateRow_(SHEETS.GOALS, existing._row, values);
    logChanges_(SHEETS.GOALS, existing.id, before, values, actor);
  } else {
    values['目標ID'] = 'G' + uuid_().slice(0, 8);
    values['選手ID'] = playerId;
    values['項目コード'] = code;
    values['基準測定日ID'] = sessionId;
    appendRows_(SHEETS.GOALS, [values]);
  }
  reloadGoals_(ctx);
  return values;
}

function reloadGoals_(ctx) {
  invalidate_(SHEETS.GOALS);
  var fresh = loadCtx_();
  ctx.goals = fresh.goals;
}

// ======================================================================
// 公開API
// ======================================================================

/** 起動時に1回呼ぶ。ユーザー・設定・名簿・測定日など */
function api_bootstrap() {
  var user = requireCoach_();
  var ctx = loadCtx_();
  var players = sortPlayers_(ctx.players.slice());
  var active = players.filter(function (p) { return p.status === '在籍'; });
  var sessions = ctx.sessions.slice().reverse();

  // ホーム：直近の測定日の未入力選手数
  var latest = null;
  for (var i = ctx.sessions.length - 1; i >= 0; i--) {
    if (ctx.sessions[i].date <= ctx.today) { latest = ctx.sessions[i]; break; }
  }
  var upcoming = ctx.sessions.filter(function (s) { return s.date > ctx.today; });
  var stats = null;
  if (latest) {
    var codes = ctx.items.filter(function (it) {
      return it.enabled && (it.code !== HEIGHT_CODE || latest.height) && (it.big3 || it.code === WEIGHT_CODE || it.code === HEIGHT_CODE || it.category === '体格' || it.category === '筋力');
    }).map(function (it) { return it.code; });
    var missing = active.filter(function (p) {
      return codes.some(function (c) { return !recordsOf_(ctx, latest.id, p.id, c).length; });
    });
    stats = { session: latest, missing: missing.length, total: active.length,
      missingNames: missing.map(function (p) { return p.name; }) };
  }
  var next = upcoming.length ? upcoming[0] : null;
  var nextPlanned = latest ? addDays_(latest.date, Calc.toNum(ctx.settings.measure_interval_days) || 14) : null;

  var reportSession = latest || (ctx.sessions.length ? ctx.sessions[ctx.sessions.length - 1] : null);
  if (user.inputOnly) {
    // 入力専用の端末には、入力に必要な名簿（名字・学年）と測定日だけを渡す
    return {
      user: user, settings: ctx.settings, items: ctx.items, cycles: [], players: players.map(inputOnlyPlayer_),
      sessions: sessions.filter(function (s) { return inputOnlyOpen_(ctx, s); }), choices: CHOICES, today: ctx.today,
      home: { latest: stats && inputOnlyOpen_(ctx, stats.session) ? { session: stats.session, missing: stats.missing, total: stats.total, missingNames: [] } : null,
        next: next, nextPlanned: nextPlanned, fiscalYear: Calc.fiscalYear(ctx.today), report: reportSession },
      coaches: []
    };
  }
  return {
    user: user, settings: ctx.settings, items: ctx.items, cycles: ctx.cycles, players: players,
    sessions: sessions, choices: CHOICES, today: ctx.today,
    home: { latest: stats, next: next, nextPlanned: nextPlanned, fiscalYear: Calc.fiscalYear(ctx.today), report: reportSession },
    coaches: user.isAdmin ? coachList_() : []
  };
}

/** 入力専用の端末で開ける測定日：今日から14日前以降（当日入力と欠席者の後日入力のため） */
var INPUT_ONLY_DAYS_ = 14;
function inputOnlyOpen_(ctx, session) {
  return session.date >= addDays_(ctx.today, -INPUT_ONLY_DAYS_);
}
function requireOpenForInput_(user, ctx, session) {
  if (user.inputOnly && !inputOnlyOpen_(ctx, session)) {
    var e = new Error('入力専用の端末では、' + INPUT_ONLY_DAYS_ + '日より前の測定日は開けません。部の iPad で開いてください');
    e.code = 'INPUT_ONLY';
    throw e;
  }
}

/** 目標・練習重量で使う測定日：今日までで一番新しい測定日（なければ一番新しい測定日） */
function reportSessionOf_(ctx) {
  for (var i = ctx.sessions.length - 1; i >= 0; i--) {
    if (ctx.sessions[i].date <= ctx.today) return ctx.sessions[i];
  }
  return ctx.sessions.length ? ctx.sessions[ctx.sessions.length - 1] : null;
}
/** 入力専用の端末で目標・練習重量を開けるのは、直近14日の測定日と、今の練習の基準になっている測定日 */
function requireReportForInput_(user, ctx, session) {
  if (!user.inputOnly) return;
  var current = reportSessionOf_(ctx);
  if (current && current.id === session.id) return;
  requireOpenForInput_(user, ctx, session);
}

function inputOnlyPlayer_(p) {
  return { id: p.id, name: p.name, kana: p.kana, entryYear: p.entryYear, grade: p.grade, status: p.status, position: p.position };
}

function coachList_() {
  var devices = deviceCounts_();
  var now = now_();
  return rows_(SHEETS.COACHES).filter(function (c) { return c['メールアドレス']; }).map(function (c) {
    var email = String(c['メールアドレス']).toLowerCase();
    var exp = String(c['登録コード期限'] || '');
    return { email: email, name: c['氏名'], role: c['権限'], enabled: bool_(c['有効']),
      devices: (devices[email] || {}).all || 0, inputDevices: (devices[email] || {}).input || 0,
      codeKind: normalizeKind_(c['登録コード種別']), codePending: !!(c['登録コードハッシュ'] && exp >= now), codeExpires: exp };
  });
}

function addDays_(dateStr, days) {
  var d = Calc.parseDate(dateStr);
  d.setDate(d.getDate() + days);
  return Utilities.formatDate(d, tz_(), 'yyyy-MM-dd');
}

/** 身長測定の自動提案：前回身長を測った日から height_interval_days 以上空いていれば TRUE */
function suggestHeight_(ctx, dateStr) {
  var interval = Calc.toNum(ctx.settings.height_interval_days) || 28;
  var last = null;
  ctx.sessions.forEach(function (s) { if (s.height && s.date < dateStr) last = s; });
  return !last || Calc.daysBetween(last.date, dateStr) >= interval;
}

function api_suggestHeight(dateStr) {
  requireCoach_();
  return suggestHeight_(loadCtx_(), dateStr);
}

/** S2 測定日の作成 */
function api_createSession(input) {
  var user = requireCoach_();
  return withLock_(function () {
    var date = String(input.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日付を入力してください');
    var id = 'S' + date.replace(/-/g, '');
    var exists = rows_(SHEETS.SESSIONS).some(function (r) { return String(r['測定日ID']) === id; });
    if (exists) throw new Error(date + ' の測定日は既にあります');
    var ctx = loadCtx_();
    var height = input.height === undefined || input.height === null ? suggestHeight_(ctx, date) : !!input.height;
    var row = {
      '測定日ID': id, '測定日': date, '区分': input.type || '定期', '身長測定': height,
      '練習モード': input.mode || ctx.settings.training_mode || '冬季', '実施条件': input.conditions || '',
      '作成者': user.name, '作成日時': now_()
    };
    appendRows_(SHEETS.SESSIONS, [row]);
    return sessionView_(row);
  });
}

/** 測定日の区分・身長測定・練習モード・実施条件の変更 */
function api_updateSession(sessionId, input) {
  var user = requireCoach_();
  return withLock_(function () {
    var row = rows_(SHEETS.SESSIONS).filter(function (r) { return String(r['測定日ID']) === sessionId; })[0];
    if (!row) throw new Error('測定日が見つかりません');
    var changes = {};
    if (input.type !== undefined) changes['区分'] = input.type;
    if (input.height !== undefined) changes['身長測定'] = !!input.height;
    if (input.mode !== undefined) changes['練習モード'] = input.mode;
    if (input.conditions !== undefined) changes['実施条件'] = input.conditions;
    updateRow_(SHEETS.SESSIONS, row._row, changes);
    logChanges_(SHEETS.SESSIONS, sessionId, row, changes, user.name);
    var updated = {};
    Object.keys(row).forEach(function (k) { updated[k] = row[k]; });
    Object.keys(changes).forEach(function (k) { updated[k] = changes[k]; });
    return sessionView_(updated);
  });
}

/**
 * S3・S4 測定入力用。その測定日の全選手・全項目の記録と、前回の記録。
 */
function api_getEntry(sessionId) {
  var user = requireCoach_();
  var ctx = loadCtx_();
  var session = ctx.sessions[ctx.sessionIndex[sessionId]];
  if (!session) throw new Error('測定日が見つかりません');
  requireOpenForInput_(user, ctx, session);
  var players = sortPlayers_(ctx.players.filter(function (p) {
    if (p.status === '在籍') return true;
    // 在籍以外でも、この測定日に記録があれば表示する（後から状態を変えた場合）
    return ctx.items.some(function (it) { return recordsOf_(ctx, sessionId, p.id, it.code).length; });
  }).map(function (p) {
    var q = {};
    Object.keys(p).forEach(function (k) { q[k] = p[k]; });
    q.grade = Calc.grade(p.entryYear, session.date);
    return q;
  }));
  var entries = {};
  players.forEach(function (p) {
    ctx.items.forEach(function (it) {
      var recs = recordsOf_(ctx, sessionId, p.id, it.code);
      // 入力専用の端末には過去の記録を渡さない（この測定日に入力した分だけ）
      var prev = user.inputOnly ? null : prevRep_(ctx, sessionId, p.id, it.code);
      var prevRow = prev ? prev.rep.row : null;
      if (!recs.length && !prev) return;
      entries[p.id + '|' + it.code] = {
        records: recs.map(function (r) { var c = {}; Object.keys(r).forEach(function (k) { if (k !== '_row') c[k] = r[k]; }); return c; }),
        prev: prev ? {
          date: prev.session.date, value: prev.rep.value, valueType: prev.rep.valueType,
          weight: prevRow.weight, reps: prevRow.reps, raw: prevRow.value, form: prevRow.form, aids: prevRow.aids
        } : null
      };
    });
  });
  return { session: session, players: user.inputOnly ? players.map(inputOnlyPlayer_) : players, entries: entries };
}

/**
 * 測定記録の保存。entries: [{playerId, itemCode, recordId?, value?, weight?, reps?, valueType?,
 *   form?, aids?, reason?, note?}]
 */
function api_saveRecords(sessionId, entries) {
  var user = requireCoach_();
  return withLock_(function () {
    var ctx = loadCtx_();
    if (ctx.sessionIndex[sessionId] === undefined) throw new Error('測定日が見つかりません');
    requireOpenForInput_(user, ctx, ctx.sessions[ctx.sessionIndex[sessionId]]);
    var ts = now_();
    var appended = [];
    var updated = 0, unchanged = 0;
    var touched = {};
    var table = readTable_(SHEETS.RECORDS);

    (entries || []).forEach(function (e) {
      var item = ctx.itemByCode[e.itemCode];
      if (!item) throw new Error('測定項目 ' + e.itemCode + ' がありません');
      if (!ctx.playerById[e.playerId]) throw new Error('選手 ' + e.playerId + ' がいません');
      var row = buildRecordRow_(e, item, ctx.settings);

      var existing = null;
      var list = recordsOf_(ctx, sessionId, e.playerId, e.itemCode);
      if (e.recordId) existing = list.filter(function (r) { return r.id === e.recordId; })[0] || null;
      else if (list.length) existing = list[0];

      if (existing) {
        var before = table.rows.filter(function (r) { return r._row === existing._row; })[0];
        var diff = false;
        Object.keys(row).forEach(function (k) { if (!sameValue_(before[k], row[k])) diff = true; });
        if (!diff) { unchanged++; return; }
        row['更新日時'] = ts;
        row['入力者'] = user.name;
        updateRow_(SHEETS.RECORDS, existing._row, row);
        logChanges_(SHEETS.RECORDS, existing.id, before, row, user.name);
        table = readTable_(SHEETS.RECORDS);
        updated++;
      } else {
        if (!row['未実施理由'] && row['値'] === '' && row['重量kg'] === '') return;
        row['記録ID'] = uuid_();
        row['測定日ID'] = sessionId;
        row['選手ID'] = e.playerId;
        row['項目コード'] = e.itemCode;
        row['入力者'] = user.name;
        row['入力日時'] = ts;
        row['更新日時'] = ts;
        appended.push(row);
      }
      if (item.big3) touched[e.playerId + '|' + e.itemCode] = true;
    });
    appendRows_(SHEETS.RECORDS, appended);

    // 目標の更新
    var goalCount = 0;
    if (Object.keys(touched).length) {
      var fresh = loadCtx_();
      Object.keys(touched).forEach(function (k) {
        var parts = k.split('|');
        upsertGoal_(fresh, sessionId, parts[0], parts[1], user.name);
        goalCount++;
      });
    }
    return { added: appended.length, updated: updated, unchanged: unchanged, goals: goalCount, savedAt: ts };
  });
}

function buildRecordRow_(e, item, settings) {
  var reason = e.reason ? String(e.reason) : '';
  var row = {
    '値': '', '重量kg': '', '回数': '', '値種別': '', '推定1RMkg': '', '計算式': '',
    'フォーム条件': e.form || '', '補助具': e.aids || '', '未実施理由': reason, '備考': e.note || ''
  };
  if (reason) return row;
  if (item.inputType === '単一値') {
    var v = Calc.toNum(e.value);
    if (v !== null) { row['値'] = v; row['値種別'] = '実測'; }
    return row;
  }
  var w = Calc.toNum(e.weight);
  var r = Calc.toNum(e.reps);
  if (w === null) return row;
  if (w <= 0) throw new Error(item.name + 'の重量が正しくありません');
  if (e.valueType === '実測') {
    row['重量kg'] = w; row['回数'] = 1; row['値種別'] = '実測'; row['推定1RMkg'] = Calc.round1(w); row['計算式'] = '実測';
    return row;
  }
  if (r === null || r < 1) throw new Error(item.name + 'の回数を入力してください');
  var est = Calc.estimate1RM(w, r, settings);
  row['重量kg'] = w; row['回数'] = Math.round(r); row['値種別'] = '推定';
  row['推定1RMkg'] = est.value === null ? '' : est.value;
  row['計算式'] = est.excluded ? est.formula + '（推定対象外）' : est.formula;
  return row;
}

/** 測定記録を1件削除せずに空にする代わりに、未実施理由で扱う。削除APIは用意しない。 */

// ----------------------------------------------------------------------
// S5 選手詳細
// ----------------------------------------------------------------------

function api_getPlayerDetail(playerId) {
  requireCoach_();
  var ctx = loadCtx_();
  var p = ctx.playerById[playerId];
  if (!p) throw new Error('選手が見つかりません');
  var big3 = big3Items_(ctx);
  var rows = [];
  ctx.sessions.forEach(function (s) {
    var has = ctx.items.some(function (it) { return recordsOf_(ctx, s.id, p.id, it.code).length; });
    if (!has) return;
    var line = { session: s, grade: Calc.grade(p.entryYear, s.date), items: {}, goals: {} };
    ctx.items.forEach(function (it) {
      var recs = recordsOf_(ctx, s.id, p.id, it.code);
      if (!recs.length) return;
      var rep = Calc.representative(recs, it.inputType);
      var row = rep.row || recs[0];
      line.items[it.code] = {
        status: rep.status, value: rep.value, valueType: rep.valueType || null,
        weight: row.weight, reps: row.reps, form: row.form, aids: row.aids, reason: rep.reason || row.reason,
        sets: recs.length
      };
      var g = ctx.goals[s.id + '|' + p.id + '|' + it.code];
      if (g) line.goals[it.code] = { adopted: g.adopted, judgment: g.judgment, reason: g.reason };
    });
    var t = big3Of_(ctx, s.id, p.id);
    line.big3 = { total: t.total, label: t.label, hasEstimate: t.hasEstimate, relative: t.relative };
    line.ratios = {};
    big3.forEach(function (it) {
      var r = line.items[it.code];
      if (r && r.status === 'ok' && t.bodyWeight) line.ratios[it.code] = Calc.round2(r.value / t.bodyWeight);
    });
    rows.push(line);
  });

  // 条件の違い：前回と比べてフォーム条件・補助具・実施条件が違う記録に印
  var lastCond = {};
  rows.forEach(function (line) {
    Object.keys(line.items).forEach(function (code) {
      var r = line.items[code];
      if (r.status !== 'ok') return;
      var cond = [r.form || '', r.aids || '', line.session.conditions || ''].join('|');
      if (lastCond[code] !== undefined && lastCond[code] !== cond) r.condChanged = true;
      lastCond[code] = cond;
    });
  });

  var summary = {};
  function seriesChange(getter, digits) {
    var vals = rows.map(getter).filter(function (v) { return v !== null && v !== undefined; });
    if (!vals.length) return null;
    var cur = vals[vals.length - 1];
    return {
      current: cur, first: vals[0], prev: vals.length > 1 ? vals[vals.length - 2] : null,
      fromFirst: vals.length > 1 ? Calc.change(cur, vals[0], digits) : null,
      fromPrev: vals.length > 1 ? Calc.change(cur, vals[vals.length - 2], digits) : null
    };
  }
  ctx.items.forEach(function (it) {
    summary[it.code] = seriesChange(function (l) {
      var r = l.items[it.code]; return r && r.status === 'ok' ? r.value : null;
    }, 1);
  });
  summary.big3 = seriesChange(function (l) { return l.big3.total; }, 1);
  summary.relative = seriesChange(function (l) { return l.big3.relative; }, 2);

  var view = {};
  Object.keys(p).forEach(function (k) { view[k] = p[k]; });
  return { player: view, rows: rows.reverse(), summary: summary };
}

// ----------------------------------------------------------------------
// S6 目標・練習重量 / S7 印刷用一覧
// ----------------------------------------------------------------------

function api_getReport(sessionId) {
  var user = requireCoach_();
  var ctx = loadCtx_();
  var idx = ctx.sessionIndex[sessionId];
  var session = ctx.sessions[idx];
  if (!session) throw new Error('測定日が見つかりません');
  requireReportForInput_(user, ctx, session);

  // 目標が未作成の記録があれば作る（setup 前のデータ・シートで直接入力した記録など）
  var missingGoals = [];
  var big3 = big3Items_(ctx);
  ctx.players.forEach(function (p) {
    big3.forEach(function (it) {
      if (!ctx.goals[sessionId + '|' + p.id + '|' + it.code] &&
          repOf_(ctx, sessionId, p.id, it.code).status === Calc.STATUS.OK) missingGoals.push([p.id, it.code]);
    });
  });
  if (missingGoals.length) {
    withLock_(function () {
      var fresh = loadCtx_();
      missingGoals.forEach(function (m) { upsertGoal_(fresh, sessionId, m[0], m[1], user.name); });
    });
    ctx = loadCtx_();
  }

  var next = ctx.sessions[idx + 1] || null;
  var nextDate = next ? next.date : addDays_(session.date, Calc.toNum(ctx.settings.measure_interval_days) || 14);
  var cycle = cycleFor_(ctx.cycles, session.mode);

  var players = sortPlayers_(ctx.players.filter(function (p) {
    if (p.status === '在籍') return true;
    return ctx.items.some(function (it) { return recordsOf_(ctx, sessionId, p.id, it.code).length; });
  }).map(function (p) {
    var q = {};
    Object.keys(p).forEach(function (k) { q[k] = p[k]; });
    q.grade = Calc.grade(p.entryYear, session.date);
    return q;
  }));

  var list = players.map(function (p) {
    var w = repOf_(ctx, sessionId, p.id, WEIGHT_CODE);
    var wPrev = prevRep_(ctx, sessionId, p.id, WEIGHT_CODE);
    var weight = {
      status: w.status, value: w.value, reason: w.reason || '',
      diff: w.status === 'ok' && wPrev ? Calc.change(w.value, wPrev.rep.value).diff : null,
      direction: w.status === 'ok' && wPrev ? Calc.weightDirection(p.weightGoal, w.value, wPrev.rep.value, ctx.settings) : ''
    };

    var items = {};
    big3.forEach(function (it) {
      var rep = repOf_(ctx, sessionId, p.id, it.code);
      var prev = prevRep_(ctx, sessionId, p.id, it.code);
      var history = [];
      for (var k = 0; k < 3; k++) {
        var h = prevRep_(ctx, sessionId, p.id, it.code, k);
        if (!h) break;
        history.push({ date: h.session.date, value: h.rep.value, valueType: h.rep.valueType });
      }
      var goalRow = ctx.goals[sessionId + '|' + p.id + '|' + it.code];
      var goal;
      var maxForPlan = null;
      var carried = false;
      if (rep.status === 'ok' && goalRow) {
        goal = { id: goalRow.id, adopted: goalRow.adopted, auto: goalRow.auto, override: goalRow.override,
          judgment: goalRow.judgment, autoJudgment: goalRow.autoJudgment, reason: goalRow.reason,
          overrideBy: goalRow.overrideBy, increment: goalRow.increment, carried: false };
        maxForPlan = rep.value;
      } else {
        // 未実施・推定対象外：前回の採用目標と練習重量を引き継ぐ
        var pg = prevGoal_(ctx, sessionId, p.id, it.code);
        goal = { id: null, adopted: pg ? pg.goal.adopted : null, auto: null, override: null,
          judgment: pg ? '前回から引継ぎ' : '', reason: '', carried: true };
        maxForPlan = prev ? prev.rep.value : null;
        carried = true;
      }
      var plan = Calc.trainingPlan(maxForPlan, cycle, ctx.settings).map(function (pl) {
        var adj = ctx.adjust[sessionId + '|' + p.id + '|' + it.code + '|' + pl.n];
        if (adj) {
          pl.auto = { weight: pl.weight, reps: pl.reps, sets: pl.sets };
          if (adj.weight !== null) pl.weight = adj.weight;
          if (adj.reps !== null) pl.reps = adj.reps;
          if (adj.sets !== null) pl.sets = adj.sets;
          pl.adjusted = true;
          pl.adjustReason = adj.reason;
        }
        var done = ctx.practice[sessionId + '|' + p.id + '|' + it.code + '|' + pl.n];
        pl.done = done ? { date: done.date, by: done.by } : null;
        return pl;
      });
      var row = rep.row || {};
      var prevRow = prev ? prev.rep.row : null;
      var condChanged = !!(rep.status === 'ok' && prevRow &&
        ((row.form || '') !== (prevRow.form || '') || (row.aids || '') !== (prevRow.aids || '') ||
         (session.conditions || '') !== (prev.session.conditions || '')));
      items[it.code] = {
        status: rep.status, value: rep.value, valueType: rep.valueType || null, reason: rep.reason || '',
        weight: row.weight, reps: row.reps,
        diff: rep.status === 'ok' && prev ? Calc.change(rep.value, prev.rep.value).diff : null,
        history: history, goal: goal, plan: plan, planCarried: carried, condChanged: condChanged
      };
    });

    var t = big3Of_(ctx, sessionId, p.id);
    var tPrev = null;
    for (var i = idx - 1; i >= 0; i--) {
      var bt = big3Of_(ctx, ctx.sessions[i].id, p.id);
      if (bt.total !== null) { tPrev = bt; break; }
    }
    return {
      player: p, weight: weight, items: items,
      big3: { total: t.total, label: t.label, hasEstimate: t.hasEstimate, relative: t.relative,
        diff: t.total !== null && tPrev ? Calc.change(t.total, tPrev.total).diff : null,
        relDiff: t.relative !== null && tPrev && tPrev.relative !== null ? Calc.change(t.relative, tPrev.relative, 2).diff : null }
    };
  });

  if (user.inputOnly) list = list.map(inputOnlyReportRow_);
  return {
    session: session, nextDate: nextDate, nextIsPlanned: !next, cycle: cycle,
    items: big3, rows: list, settings: ctx.settings, inputOnly: !!user.inputOnly
  };
}

/** 入力専用の端末には、目標と練習重量に必要な分だけ渡す（体重・過去の記録・相対筋力・上書きの理由は渡さない） */
function inputOnlyReportRow_(row) {
  var items = {};
  Object.keys(row.items).forEach(function (code) {
    var it = row.items[code];
    items[code] = {
      status: it.status, value: it.value, valueType: it.valueType, reason: it.reason, weight: it.weight, reps: it.reps,
      diff: it.diff, history: [], condChanged: it.condChanged, planCarried: it.planCarried,
      goal: { id: null, adopted: it.goal.adopted, judgment: it.goal.judgment === '上書き' ? '上書き' : it.goal.judgment,
        autoJudgment: it.goal.autoJudgment, increment: it.goal.increment, carried: it.goal.carried, auto: null, override: null, reason: '', overrideBy: '' },
      plan: it.plan.map(function (pl) {
        return { n: pl.n, pct: pl.pct, weight: pl.weight, reps: pl.reps, sets: pl.sets, belowBar: pl.belowBar,
          adjusted: !!pl.adjusted, done: pl.done };
      })
    };
  });
  return {
    player: inputOnlyPlayer_(row.player), weight: { status: 'hidden' }, items: items,
    big3: { total: row.big3.total, label: row.big3.label, hasEstimate: row.big3.hasEstimate, relative: null, diff: row.big3.diff, relDiff: null }
  };
}

/** 練習の何回目が終わったかを記録する（done=false で取り消し）。入力専用の端末でも使える */
function api_markPractice(sessionId, playerId, itemCode, n, done) {
  var user = requireCoach_();
  return withLock_(function () {
    var ctx = loadCtx_();
    var session = ctx.sessions[ctx.sessionIndex[sessionId]];
    if (!session) throw new Error('測定日が見つかりません');
    requireReportForInput_(user, ctx, session);
    if (!ctx.playerById[playerId]) throw new Error('選手が見つかりません');
    var item = ctx.itemByCode[itemCode];
    if (!item || !item.big3) throw new Error('この種目は練習の記録の対象ではありません');
    n = Calc.toNum(n);
    var cycle = cycleFor_(ctx.cycles, session.mode);
    if (!cycle.some(function (c) { return Calc.toNum(c.n) === n; })) throw new Error('練習の回目が正しくありません');
    var key = sessionId + '|' + playerId + '|' + itemCode + '|' + n;
    var existing = ctx.practice[key];
    var target = sessionId + '/' + playerId + '/' + itemCode + '/' + n + '回目';
    if (done) {
      if (existing) return { ok: true, done: { date: existing.date, by: existing.by } };
      var row = { '測定日ID': sessionId, '選手ID': playerId, '項目コード': itemCode, '回目': n,
        '実施日': ctx.today, '入力者': user.name, '登録日時': now_() };
      appendRows_(SHEETS.PRACTICE, [row]);
      logChanges_(SHEETS.PRACTICE, target, {}, { '実施日': ctx.today }, user.name);
      return { ok: true, done: { date: ctx.today, by: user.name } };
    }
    if (existing) {
      sheet_(SHEETS.PRACTICE).deleteRow(existing._row);
      invalidate_(SHEETS.PRACTICE);
      logChanges_(SHEETS.PRACTICE, target, { '実施日': existing.date }, { '実施日': '（取り消し）' }, user.name);
    }
    return { ok: true, done: null };
  });
}

/** S6 目標の上書き。value を空にすると上書きを取り消す */
function api_overrideGoal(sessionId, playerId, itemCode, value, reason) {
  var user = requireCoach_();
  return withLock_(function () {
    var ctx = loadCtx_();
    var g = ctx.goals[sessionId + '|' + playerId + '|' + itemCode];
    if (!g) throw new Error('この選手・種目の目標はまだありません（今回の記録を先に保存してください）');
    var v = Calc.toNum(value);
    if (value !== '' && value !== null && v === null) throw new Error('目標重量は数値で入力してください');
    if (v !== null && !String(reason || '').trim()) throw new Error('上書きの理由を入力してください');
    var changes = v !== null ? {
      '上書き目標kg': v, '採用目標kg': v, '判定': Calc.JUDGE.OVERRIDE,
      '上書き理由': String(reason).trim(), '上書き者': user.name, '更新日時': now_()
    } : {
      '上書き目標kg': '', '採用目標kg': g.auto, '判定': g.autoJudgment,
      '上書き理由': '', '上書き者': '', '更新日時': now_()
    };
    var before = { '上書き目標kg': g.override, '採用目標kg': g.adopted, '判定': g.judgment,
      '上書き理由': g.reason, '上書き者': g.overrideBy };
    updateRow_(SHEETS.GOALS, g._row, changes);
    logChanges_(SHEETS.GOALS, g.id, before, changes, user.name);
    return { ok: true };
  });
}

/** S6 練習重量の個別調整（表示のみ変更し、記録として残す）。weight を空にすると調整を取り消す */
function api_saveAdjustment(sessionId, playerId, itemCode, n, weight, reps, sets, reason) {
  var user = requireCoach_();
  return withLock_(function () {
    var ctx = loadCtx_();
    var key = sessionId + '|' + playerId + '|' + itemCode + '|' + n;
    var existing = ctx.adjust[key];
    var target = sessionId + '/' + playerId + '/' + itemCode + '/' + n + '回目';
    var w = Calc.toNum(weight);
    if (w === null) {
      if (existing) {
        logChanges_(SHEETS.ADJUST, target, { '重量kg': existing.weight }, { '重量kg': '（調整を取り消し）' }, user.name);
        sheet_(SHEETS.ADJUST).deleteRow(existing._row);
        invalidate_(SHEETS.ADJUST);
      }
      return { ok: true };
    }
    var row = { '重量kg': w, '回数': Calc.toNum(reps), 'セット数': Calc.toNum(sets), '理由': reason || '',
      '入力者': user.name, '更新日時': now_() };
    if (existing) {
      updateRow_(SHEETS.ADJUST, existing._row, row);
      logChanges_(SHEETS.ADJUST, target, { '重量kg': existing.weight, '回数': existing.reps, 'セット数': existing.sets,
        '理由': existing.reason }, row, user.name);
    } else {
      row['測定日ID'] = sessionId; row['選手ID'] = playerId; row['項目コード'] = itemCode; row['回目'] = n;
      appendRows_(SHEETS.ADJUST, [row]);
      logChanges_(SHEETS.ADJUST, target, {}, row, user.name);
    }
    return { ok: true };
  });
}

// ----------------------------------------------------------------------
// S8 名簿・設定（管理者のみ）
// ----------------------------------------------------------------------

var PLAYER_FIELDS_ = ['氏名', 'ふりがな', '入学年度', '在籍状況', 'ポジション', 'サブポジション', '投打', '体重目標',
  '目標体重kg', '備考'];

function api_savePlayer(input) {
  var user = requireAdmin_();
  return withLock_(function () { return savePlayerInternal_(input, user.name); });
}

function savePlayerInternal_(input, actor) {
  if (!String(input['氏名'] || '').trim()) throw new Error('氏名を入力してください');
  var entryYear = Calc.toNum(input['入学年度']);
  if (entryYear === null) throw new Error('入学年度を入力してください');
  var all = rows_(SHEETS.PLAYERS);
  var values = {};
  PLAYER_FIELDS_.forEach(function (f) {
    if (input[f] !== undefined) values[f] = typeof input[f] === 'string' ? input[f].trim() : input[f];
  });
  values['入学年度'] = entryYear;
  if (values['目標体重kg'] !== undefined) {
    values['目標体重kg'] = Calc.toNum(values['目標体重kg']) === null ? '' : Calc.toNum(values['目標体重kg']);
  }
  values['更新日時'] = now_();
  var id = input['選手ID'] ? String(input['選手ID']) : '';
  if (id) {
    var row = all.filter(function (r) { return String(r['選手ID']) === id; })[0];
    if (!row) throw new Error('選手が見つかりません');
    updateRow_(SHEETS.PLAYERS, row._row, values);
    logChanges_(SHEETS.PLAYERS, id, row, values, actor);
    return { id: id };
  }
  var prefix = 'P' + entryYear + '-';
  var maxSeq = 0;
  all.forEach(function (r) {
    var s = String(r['選手ID']);
    if (s.indexOf(prefix) === 0) maxSeq = Math.max(maxSeq, Number(s.slice(prefix.length)) || 0);
  });
  id = prefix + ('00' + (maxSeq + 1)).slice(-3);
  values['選手ID'] = id;
  values['在籍状況'] = values['在籍状況'] || '在籍';
  values['登録日時'] = now_();
  appendRows_(SHEETS.PLAYERS, [values]);
  logChanges_(SHEETS.PLAYERS, id, {}, values, actor);
  return { id: id };
}

function api_saveCoach(input) {
  var user = requireAdmin_();
  return withLock_(function () {
    var email = String(input.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('メールアドレスを正しく入力してください');
    var role = input.role === '管理者' ? '管理者' : '入力者';
    var enabled = input.enabled !== false;
    if (email === user.email && (!enabled || role !== '管理者')) {
      throw new Error('自分自身の管理者権限は外せません（他の管理者に依頼してください）');
    }
    var row = rows_(SHEETS.COACHES).filter(function (c) {
      return String(c['メールアドレス']).trim().toLowerCase() === email;
    })[0];
    var values = { 'メールアドレス': email, '氏名': input.name || '', '権限': role, '有効': enabled };
    if (row) {
      updateRow_(SHEETS.COACHES, row._row, values);
      logChanges_(SHEETS.COACHES, email, row, values, user.name);
      if (!enabled) revokeDevices_(email, user.name);
      return { ok: true };
    }
    appendRows_(SHEETS.COACHES, [values]);
    logChanges_(SHEETS.COACHES, email, {}, values, user.name);
    // 新しく登録したコーチには、すぐ登録コードを発行する
    return { ok: true, login: enabled ? issueLoginCode_(email, user.name, input.codeKind || DEVICE_KIND_INPUT_) : null };
  });
}

/** 登録コードを（再）発行する。端末の機種変更・コードの期限切れのとき */
function api_issueLoginCode(email, kind) {
  var user = requireAdmin_();
  return withLock_(function () { return issueLoginCode_(email, user.name, kind); });
}

/** コーチの全端末をログアウトさせる（端末の紛失時など） */
function api_revokeDevices(email) {
  var user = requireAdmin_();
  return withLock_(function () { return { revoked: revokeDevices_(email, user.name) }; });
}

function api_saveSetting(key, value) {
  var user = requireAdmin_();
  return withLock_(function () {
    var row = rows_(SHEETS.SETTINGS).filter(function (r) { return String(r['設定キー']) === key; })[0];
    if (!row) throw new Error('設定キー ' + key + ' がありません');
    var v = value;
    if (v !== '' && !isNaN(Number(v))) v = Number(v);
    if (key === 'formula' && ['Epley', 'Brzycki'].indexOf(v) < 0) throw new Error('式は Epley か Brzycki です');
    updateRow_(SHEETS.SETTINGS, row._row, { '値': v });
    logChanges_(SHEETS.SETTINGS, key, row, { '値': v }, user.name);
    return { ok: true };
  });
}

/** 練習サイクルをまとめて置き換える。rows: [{mode, n, pct, reps, sets}] */
function api_saveCycles(list) {
  var user = requireAdmin_();
  return withLock_(function () {
    var clean = (list || []).filter(function (c) { return c.mode && Calc.toNum(c.pct) !== null; }).map(function (c) {
      var pct = Calc.toNum(c.pct);
      if (pct > 1.5) pct = pct / 100;
      return { 'モード': String(c.mode), '回目': Calc.toNum(c.n), '割合': pct, '回数': Calc.toNum(c.reps),
        'セット数': Calc.toNum(c.sets) };
    });
    var before = rows_(SHEETS.CYCLES).map(function (r) {
      return [r['モード'], r['回目'], r['割合'], r['回数'], r['セット数']].join('/');
    }).join(' ; ');
    var sh = sheet_(SHEETS.CYCLES);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
    invalidate_(SHEETS.CYCLES);
    appendRows_(SHEETS.CYCLES, clean);
    var after = clean.map(function (r) {
      return [r['モード'], r['回目'], r['割合'], r['回数'], r['セット数']].join('/');
    }).join(' ; ');
    logChanges_(SHEETS.CYCLES, '練習サイクル', { '内容': before }, { '内容': after }, user.name);
    return { ok: true };
  });
}

/** S8 測定項目の有効・無効、入力範囲の変更（行の追加はスプレッドシートで行う） */
function api_saveItem(code, input) {
  var user = requireAdmin_();
  return withLock_(function () {
    var row = rows_(SHEETS.ITEMS).filter(function (r) { return String(r['項目コード']) === code; })[0];
    if (!row) throw new Error('測定項目がありません');
    var changes = {};
    if (input.enabled !== undefined) changes['有効'] = !!input.enabled;
    if (input.lower !== undefined) changes['入力下限'] = Calc.toNum(input.lower) === null ? '' : Calc.toNum(input.lower);
    if (input.upper !== undefined) changes['入力上限'] = Calc.toNum(input.upper) === null ? '' : Calc.toNum(input.upper);
    if (input.note !== undefined) changes['備考'] = input.note;
    updateRow_(SHEETS.ITEMS, row._row, changes);
    logChanges_(SHEETS.ITEMS, code, row, changes, user.name);
    return { ok: true };
  });
}

function api_getHistory(limit) {
  requireAdmin_();
  var rows = rows_(SHEETS.HISTORY);
  return rows.slice(-1 * (limit || 50)).reverse().map(function (r) {
    return { at: r['日時'], by: r['操作者'], sheet: r['シート名'], target: r['対象ID'], col: r['列名'],
      before: r['変更前'], after: r['変更後'] };
  });
}
