/**
 * Webアプリの入口（API）。画面は GitHub Pages のアプリ（web/）が持つ。
 *
 * リクエスト：POST、本文は JSON 文字列 {fn, args, token}
 *   Content-Type を text/plain にして送る（ブラウザの事前確認を起こさないため）
 * レスポンス：{ok:true, result} または {ok:false, error, code}
 *   code が 'AUTH' のときはアプリ側でログイン画面に戻す
 */
var PUBLIC_FNS_ = {
  login: function (args) { return login_(args[0], args[1], args[2]); },
  ping: function () { return { ok: true, time: now_() }; }
};

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'リクエストの形式が正しくありません' });
  }
  return json_(handleRequest_(body));
}

function handleRequest_(body) {
  REQUEST_MODE_ = true;
  REQUEST_EMAIL_ = null;
  REQUEST_INPUT_ONLY_ = false;
  DB_CACHE_ = {};
  try {
    var fn = String(body.fn || '');
    var args = Array.isArray(body.args) ? body.args : [];
    if (PUBLIC_FNS_[fn]) return { ok: true, result: PUBLIC_FNS_[fn](args) };
    if (fn === 'logout') return { ok: true, result: logout_(body.token) };
    if (!/^api_[A-Za-z]+$/.test(fn) || typeof globalFn_(fn) !== 'function') {
      return { ok: false, error: '不明な操作です: ' + fn };
    }
    REQUEST_EMAIL_ = verifyToken_(body.token);
    if (REQUEST_INPUT_ONLY_ && !INPUT_ONLY_FNS_[fn]) {
      return { ok: false, error: 'この端末は入力専用です。記録の一覧やグラフは部の iPad で見てください', code: 'INPUT_ONLY' };
    }
    var result = globalFn_(fn).apply(null, args);
    return { ok: true, result: result === undefined ? null : result };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err), code: err && err.code || '' };
  } finally {
    REQUEST_MODE_ = false;
    REQUEST_EMAIL_ = null;
    REQUEST_INPUT_ONLY_ = false;
  }
}

/** api_ で始まる公開関数だけを名前で引く */
function globalFn_(name) {
  var table = {
    api_bootstrap: api_bootstrap, api_suggestHeight: api_suggestHeight, api_createSession: api_createSession,
    api_updateSession: api_updateSession, api_getEntry: api_getEntry, api_saveRecords: api_saveRecords,
    api_getPlayerDetail: api_getPlayerDetail, api_getReport: api_getReport, api_overrideGoal: api_overrideGoal,
    api_saveAdjustment: api_saveAdjustment, api_markPractice: api_markPractice, api_savePlayer: api_savePlayer, api_saveCoach: api_saveCoach,
    api_issueLoginCode: api_issueLoginCode, api_revokeDevices: api_revokeDevices,
    api_saveSetting: api_saveSetting, api_saveCycles: api_saveCycles, api_saveItem: api_saveItem,
    api_getHistory: api_getHistory
  };
  return table[name];
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** ブラウザで URL を開いたとき（動作確認用） */
function doGet() {
  return json_({ ok: true, app: '野球部 フィジカル測定 API', time: now_() });
}
