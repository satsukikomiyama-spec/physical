/**
 * 初期設定。GAS エディタから setup() を1回実行する。何度実行しても既存データは消さない。
 *  - スプレッドシートがなければ新規作成し、スクリプトプロパティ SPREADSHEET_ID に保存
 *  - 足りないシート・列を作る（列は右端に追加）
 *  - 測定項目5件・設定の初期値・練習サイクルを、未登録のものだけ入れる
 *  - 実行したアカウントを管理者としてコーチに登録
 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var id = spreadsheetIdFrom_(props.getProperty('SPREADSHEET_ID'));
  var ss = null;
  if (id) {
    ss = SpreadsheetApp.openById(id);
    props.setProperty('SPREADSHEET_ID', id);
  } else {
    ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) ss = SpreadsheetApp.create('明聖高校野球部 フィジカル測定');
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  SS_ = ss;
  DB_CACHE_ = {};
  ss.setSpreadsheetTimeZone('Asia/Tokyo');

  Object.keys(HEADERS).forEach(function (name) { ensureSheet_(ss, name, HEADERS[name]); });

  seedRows_(SHEETS.ITEMS, '項目コード', INITIAL_ITEMS.map(function (r) {
    return objectFrom_(HEADERS[SHEETS.ITEMS], r);
  }));
  seedRows_(SHEETS.SETTINGS, '設定キー', INITIAL_SETTINGS.map(function (r) {
    return objectFrom_(HEADERS[SHEETS.SETTINGS], r);
  }));
  if (!rows_(SHEETS.CYCLES).length) {
    appendRows_(SHEETS.CYCLES, INITIAL_CYCLES.map(function (r) {
      return objectFrom_(HEADERS[SHEETS.CYCLES], r);
    }));
  }

  var email = currentEmail_();
  var adminLogin = null;
  if (email && !rows_(SHEETS.COACHES).some(function (c) {
    return String(c['メールアドレス']).toLowerCase() === email;
  })) {
    appendRows_(SHEETS.COACHES, [{ 'メールアドレス': email, '氏名': '管理者', '権限': '管理者', '有効': true }]);
    adminLogin = issueLoginCode_(email, 'setup');
  }

  // 初期シート「シート1」が空なら消す
  var first = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (first && ss.getSheets().length > 1 && first.getLastRow() === 0) ss.deleteSheet(first);

  var msg = 'セットアップ完了: ' + ss.getUrl();
  if (adminLogin) {
    msg += '\n管理者のアプリ登録コード: ' + adminLogin.code + '（メールアドレス ' + adminLogin.email +
      '、' + adminLogin.expires + ' まで有効）';
  }
  Logger.log(msg);
  return msg;
}

function objectFrom_(headers, values) {
  var o = {};
  headers.forEach(function (h, i) { if (i < values.length) o[h] = values[i]; });
  return o;
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  var lastCol = sh.getLastColumn();
  var existing = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  var missing = headers.filter(function (h) { return existing.indexOf(h) < 0; });
  if (missing.length) {
    sh.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
  }
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, existing.length + missing.length).setFontWeight('bold');
  // ID列は文字列として扱う（先頭ゼロや日付への自動変換を防ぐ）
  ['選手ID', '測定日ID', '記録ID', '目標ID', '基準測定日ID', '対象ID'].forEach(function (col) {
    var idx = existing.concat(missing).indexOf(col);
    if (idx >= 0) sh.getRange(2, idx + 1, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@');
  });
  invalidate_(name);
}

function seedRows_(name, keyCol, objs) {
  var keys = rows_(name).map(function (r) { return String(r[keyCol]); });
  var add = objs.filter(function (o) { return keys.indexOf(String(o[keyCol])) < 0; });
  appendRows_(name, add);
}

/**
 * 試験用のデモデータ（選手15人）を入れる。本番では実行しない。
 */
function seedDemoPlayers() {
  setupIfNeeded_();
  var names = [
    ['明聖 太郎', 'めいせい たろう', 2026, '投手'], ['青木 蓮', 'あおき れん', 2026, '捕手'],
    ['石田 湊', 'いしだ みなと', 2026, '内野手'], ['上野 陽翔', 'うえの はると', 2026, '内野手'],
    ['大西 樹', 'おおにし いつき', 2026, '外野手'], ['加藤 悠真', 'かとう ゆうま', 2026, '外野手'],
    ['北村 颯', 'きたむら はやて', 2026, '投手'], ['小林 大翔', 'こばやし ひろと', 2025, '投手'],
    ['斉藤 朝陽', 'さいとう あさひ', 2025, '捕手'], ['佐野 結翔', 'さの ゆいと', 2025, '内野手'],
    ['田中 海斗', 'たなか かいと', 2025, '内野手'], ['中村 奏太', 'なかむら そうた', 2025, '内野手'],
    ['野口 律', 'のぐち りつ', 2025, '外野手'], ['藤井 蒼', 'ふじい あお', 2025, '外野手'],
    ['山本 晴', 'やまもと はる', 2025, '外野手']
  ];
  var goals = ['増量', '維持', '減量'];
  names.forEach(function (n, i) {
    savePlayerInternal_({
      '氏名': n[0], 'ふりがな': n[1], '入学年度': n[2], '在籍状況': '在籍', 'ポジション': n[3],
      '投打': '右投右打', '体重目標': goals[i % 3]
    }, 'setup');
  });
}

/**
 * 管理者の登録コードを発行し直す（アプリにログインできなくなったとき、GAS エディタから実行）
 */
function issueMyLoginCode() {
  var r = issueLoginCode_(currentEmail_(), 'エディタ');
  var msg = '登録コード: ' + r.code + '（' + r.email + '、' + r.expires + ' まで有効）';
  Logger.log(msg);
  return msg;
}

function setupIfNeeded_() {
  if (!PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID')) setup();
}
