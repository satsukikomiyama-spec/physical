/**
 * スプレッドシートの読み書き。1行目の見出し（列名）で列を特定するため、列の並びが変わっても動く。
 */
var DB_CACHE_ = {};
var SS_ = null;

/** SPREADSHEET_ID には ID のほか、スプレッドシートのリンク（URL）をそのまま入れてもよい */
function spreadsheetIdFrom_(value) {
  var v = String(value || '').trim();
  var m = v.match(/\/d\/([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : v;
}

function ss_() {
  if (SS_) return SS_;
  var id = spreadsheetIdFrom_(PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID'));
  SS_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!SS_) throw new Error('スプレッドシートが設定されていません。README の初期設定で setup() を実行してください');
  return SS_;
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh && HEADERS[name] && ss_().getSheetByName(SHEETS.PLAYERS)) {
    // 新しい版で増えたシートは自動で作る（setup を再実行しなくても動くように）
    ensureSheet_(ss_(), name, HEADERS[name]);
    sh = ss_().getSheetByName(name);
  }
  if (!sh) throw new Error('シート「' + name + '」がありません。setup() を実行してください');
  return sh;
}

function tz_() {
  return Session.getScriptTimeZone() || 'Asia/Tokyo';
}

function normalizeCell_(v) {
  if (v instanceof Date) {
    if (v.getHours() === 0 && v.getMinutes() === 0 && v.getSeconds() === 0) {
      return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
    }
    return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd HH:mm:ss');
  }
  return v;
}

function bool_(v) {
  return v === true || String(v).toUpperCase() === 'TRUE';
}

function now_() {
  return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm:ss');
}

function today_() {
  return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd');
}

/** @return {{headers:string[], rows:Object[]}} rows の各要素は列名→値、_row に行番号 */
function readTable_(name) {
  if (DB_CACHE_[name]) return DB_CACHE_[name];
  var sh = sheet_(name);
  var values = sh.getDataRange().getValues();
  var headers = (values[0] || []).map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var line = values[i];
    var empty = true;
    for (var k = 0; k < line.length; k++) { if (line[k] !== '' && line[k] !== null) { empty = false; break; } }
    if (empty) continue;
    var obj = { _row: i + 1 };
    for (var j = 0; j < headers.length; j++) {
      if (headers[j]) obj[headers[j]] = normalizeCell_(line[j]);
    }
    rows.push(obj);
  }
  DB_CACHE_[name] = { headers: headers, rows: rows };
  return DB_CACHE_[name];
}

function rows_(name) {
  return readTable_(name).rows;
}

function invalidate_(name) {
  delete DB_CACHE_[name];
}

function toCellValues_(headers, obj) {
  return headers.map(function (h) {
    var v = obj[h];
    return v === undefined || v === null ? '' : v;
  });
}

/** 新しい版で増えた列がシートになければ見出しを足す（setup を再実行しなくても動くように） */
function addMissingHeaders_(name, keys) {
  var known = HEADERS[name] || [];
  var t = readTable_(name);
  var missing = keys.filter(function (k) { return known.indexOf(k) >= 0 && t.headers.indexOf(k) < 0; });
  if (!missing.length) return t;
  var sh = sheet_(name);
  sh.getRange(1, t.headers.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  invalidate_(name);
  return readTable_(name);
}

function appendRows_(name, objs) {
  if (!objs.length) return;
  var keys = {};
  objs.forEach(function (o) { Object.keys(o).forEach(function (k) { keys[k] = 1; }); });
  addMissingHeaders_(name, Object.keys(keys));
  var t = readTable_(name);
  var sh = sheet_(name);
  var values = objs.map(function (o) { return toCellValues_(t.headers, o); });
  sh.getRange(sh.getLastRow() + 1, 1, values.length, t.headers.length).setValues(values);
  invalidate_(name);
}

/** 行を書き換える。changes に含まれる列だけを更新する */
function updateRow_(name, row, changes) {
  var t = addMissingHeaders_(name, Object.keys(changes));
  var sh = sheet_(name);
  var range = sh.getRange(row, 1, 1, t.headers.length);
  var current = range.getValues()[0];
  t.headers.forEach(function (h, j) {
    if (Object.prototype.hasOwnProperty.call(changes, h)) {
      var v = changes[h];
      current[j] = v === undefined || v === null ? '' : v;
    }
  });
  range.setValues([current]);
  invalidate_(name);
}

function sameValue_(a, b) {
  var na = a === null || a === undefined ? '' : a;
  var nb = b === null || b === undefined ? '' : b;
  if (na === nb) return true;
  if (na !== '' && nb !== '' && !isNaN(Number(na)) && !isNaN(Number(nb))) return Number(na) === Number(nb);
  return String(na) === String(nb);
}

/** 変更履歴に追記する。before/after は列名→値 */
function logChanges_(sheetName, targetId, before, after, actor) {
  var rows = [];
  var ts = now_();
  Object.keys(after).forEach(function (col) {
    if (col.charAt(0) === '_' || col === '更新日時') return;
    var b = before ? before[col] : '';
    if (sameValue_(b, after[col])) return;
    rows.push({
      '日時': ts, '操作者': actor, 'シート名': sheetName, '対象ID': targetId,
      '列名': col, '変更前': b === undefined ? '' : b, '変更後': after[col] === undefined ? '' : after[col]
    });
  });
  appendRows_(SHEETS.HISTORY, rows);
  return rows.length;
}

/** 複数コーチの同時書き込みで行が壊れないよう排他制御する */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('他の人が保存中です。少し待ってからもう一度保存してください');
  try {
    // ロック取得前に読んだ内容は古い可能性があるので読み直す
    DB_CACHE_ = {};
    var result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function uuid_() {
  return Utilities.getUuid();
}
