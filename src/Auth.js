/**
 * 権限（2章）とログイン。
 *
 * アプリ（GitHub Pages の画面）は、Webアプリの URL に JSON を POST して GAS を呼ぶ。
 * Webアプリは「自分（部アカウント）として実行・全員がアクセス可」で公開するため、
 * 誰が呼んだかは「端末トークン」で判定する。
 *
 *  1. 管理者がコーチを登録し、登録コード（8文字・7日間有効・1回限り）を発行して本人に渡す
 *  2. コーチはアプリでメールアドレスと登録コードを入力する → 端末トークンを発行（端末に保存）
 *  3. 以後のリクエストは端末トークンで本人を確認する。コーチを無効にすると全端末が使えなくなる
 *
 * トークンと登録コードはハッシュ（SHA-256）だけをシートに保存する。
 */
var REQUEST_EMAIL_ = null;   // doPost で確認した本人のメールアドレス
var REQUEST_MODE_ = false;   // doPost 経由のときは Session を使わない
var REQUEST_INPUT_ONLY_ = false; // 入力専用の端末（個人のスマホ）からのリクエスト

/** 端末の種別。入力専用の端末は、測定の入力に必要な最小限のデータしか受け取れない */
var DEVICE_KIND_FULL_ = '閲覧可';
var DEVICE_KIND_INPUT_ = '入力専用';
var INPUT_ONLY_FNS_ = { api_bootstrap: 1, api_getEntry: 1, api_saveRecords: 1, api_createSession: 1, api_suggestHeight: 1,
  api_getReport: 1, api_markPractice: 1 };

function normalizeKind_(kind) {
  return kind === DEVICE_KIND_INPUT_ || kind === 'input' ? DEVICE_KIND_INPUT_ : DEVICE_KIND_FULL_;
}

var CODE_ALPHABET_ = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 紛らわしい I O 0 1 を除く
var CODE_VALID_DAYS_ = 7;
var MAX_LOGIN_FAILURES_ = 5;
var TOKEN_TOUCH_INTERVAL_MS_ = 60 * 60 * 1000;

function currentEmail_() {
  if (REQUEST_MODE_) return REQUEST_EMAIL_ || '';
  var email = '';
  try { email = Session.getActiveUser().getEmail() || ''; } catch (e) { email = ''; }
  return email.trim().toLowerCase();
}

function findCoach_(email) {
  if (!email) return null;
  var coach = null;
  rows_(SHEETS.COACHES).forEach(function (c) {
    if (String(c['メールアドレス']).trim().toLowerCase() === email && bool_(c['有効'])) coach = c;
  });
  return coach;
}

/** @return {{email:string, name:string, role:string, isAdmin:boolean}} */
function requireCoach_() {
  var email = currentEmail_();
  var coach = findCoach_(email);
  if (!coach) throw authError_('権限がありません');
  var inputOnly = REQUEST_MODE_ && REQUEST_INPUT_ONLY_;
  return {
    email: email,
    name: String(coach['氏名'] || email),
    role: String(coach['権限'] || '入力者'),
    isAdmin: coach['権限'] === '管理者' && !inputOnly,
    inputOnly: inputOnly
  };
}

function requireAdmin_() {
  var user = requireCoach_();
  if (!user.isAdmin) throw new Error('この操作は管理者のみできます');
  return user;
}

function authError_(msg) {
  var e = new Error(msg);
  e.code = 'AUTH';
  return e;
}

function sha256_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var v = (b < 0 ? b + 256 : b).toString(16); return v.length === 1 ? '0' + v : v; }).join('');
}

function randomCode_(length) {
  // UUID v4 の乱数部分から文字を作る
  var hex = (Utilities.getUuid() + Utilities.getUuid()).replace(/[^0-9a-f]/g, '');
  var out = '';
  for (var i = 0; out.length < length && i + 2 <= hex.length; i += 2) {
    out += CODE_ALPHABET_.charAt(parseInt(hex.substr(i, 2), 16) % CODE_ALPHABET_.length);
  }
  return out;
}

function normalizeCode_(code) {
  return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}

/** 登録コードを発行する（管理者が実行）。コードそのものは返り値でだけ渡し、シートにはハッシュを残す */
function issueLoginCode_(email, actor, kind) {
  kind = normalizeKind_(kind);
  email = String(email || '').trim().toLowerCase();
  var row = rows_(SHEETS.COACHES).filter(function (c) {
    return String(c['メールアドレス']).trim().toLowerCase() === email;
  })[0];
  if (!row) throw new Error('コーチ ' + email + ' が登録されていません');
  var code = randomCode_(8);
  var expires = new Date(Date.now() + CODE_VALID_DAYS_ * 86400000);
  updateRow_(SHEETS.COACHES, row._row, {
    '登録コードハッシュ': sha256_(email + ':' + code),
    '登録コード期限': Utilities.formatDate(expires, tz_(), 'yyyy-MM-dd HH:mm:ss'),
    'ログイン失敗回数': 0,
    '登録コード種別': kind
  });
  logChanges_(SHEETS.COACHES, email, { '登録コード': '' }, { '登録コード': '発行（' + kind + '・' + CODE_VALID_DAYS_ + '日間有効）' }, actor);
  return { email: email, code: code.slice(0, 4) + '-' + code.slice(4), expires: Utilities.formatDate(expires, tz_(), 'yyyy-MM-dd HH:mm'), kind: kind };
}

/** ログイン：メールアドレス＋登録コード → 端末トークン */
function login_(email, code, deviceName) {
  return withLock_(function () {
    email = String(email || '').trim().toLowerCase();
    code = normalizeCode_(code);
    var generic = 'メールアドレスまたは登録コードが違います';
    var row = rows_(SHEETS.COACHES).filter(function (c) {
      return String(c['メールアドレス']).trim().toLowerCase() === email;
    })[0];
    if (!row || !bool_(row['有効'])) throw authError_(generic);
    var failures = Number(row['ログイン失敗回数']) || 0;
    if (failures >= MAX_LOGIN_FAILURES_) {
      throw authError_('失敗が続いたため、この登録コードは使えなくなりました。管理者に新しいコードの発行を依頼してください');
    }
    var hash = String(row['登録コードハッシュ'] || '');
    var expires = String(row['登録コード期限'] || '');
    var expired = !expires || expires < now_();
    if (!hash || expired || hash !== sha256_(email + ':' + code)) {
      updateRow_(SHEETS.COACHES, row._row, { 'ログイン失敗回数': failures + 1 });
      throw authError_(hash && expired ? '登録コードの有効期限が切れています。管理者に新しいコードの発行を依頼してください' : generic);
    }
    // コードは1回限り
    var kind = normalizeKind_(row['登録コード種別']);
    updateRow_(SHEETS.COACHES, row._row, { '登録コードハッシュ': '', '登録コード期限': '', 'ログイン失敗回数': 0, '登録コード種別': '' });
    var token = randomCode_(12) + uuidCompact_() + uuidCompact_();
    appendRows_(SHEETS.DEVICES, [{
      'トークンハッシュ': sha256_(token), 'メールアドレス': email, '端末名': String(deviceName || '').slice(0, 80),
      '発行日時': now_(), '最終利用日時': now_(), '有効': true, '種別': kind
    }]);
    logChanges_(SHEETS.DEVICES, email, { 'ログイン': '' }, { 'ログイン': String(deviceName || '端末').slice(0, 80) + '（' + kind + '）' }, row['氏名'] || email);
    return { token: token, email: email, name: row['氏名'] || email, role: row['権限'] || '入力者', inputOnly: kind === DEVICE_KIND_INPUT_ };
  });
}

function uuidCompact_() {
  return Utilities.getUuid().replace(/-/g, '');
}

/** 端末トークンを確認して本人のメールアドレスを返す。無効なら AUTH エラー。入力専用の端末なら REQUEST_INPUT_ONLY_ を立てる */
function verifyToken_(token) {
  if (!token || String(token).length < 40) throw authError_('ログインしてください');
  var hash = sha256_(token);
  var t = readTable_(SHEETS.DEVICES);
  var dev = t.rows.filter(function (r) { return r['トークンハッシュ'] === hash; })[0];
  if (!dev || !bool_(dev['有効'])) throw authError_('ログインの有効期限が切れました。もう一度ログインしてください');
  var email = String(dev['メールアドレス']).toLowerCase();
  if (!findCoach_(email)) throw authError_('権限がありません');
  REQUEST_INPUT_ONLY_ = normalizeKind_(dev['種別']) === DEVICE_KIND_INPUT_;
  // 最終利用日時は1時間に1回だけ書く（書き込みを減らす）
  var last = Date.parse(String(dev['最終利用日時']).replace(' ', 'T') + '+09:00');
  if (!last || Date.now() - last > TOKEN_TOUCH_INTERVAL_MS_) {
    var col = t.headers.indexOf('最終利用日時') + 1;
    if (col > 0) sheet_(SHEETS.DEVICES).getRange(dev._row, col).setValue(now_());
  }
  return email;
}

/** この端末をログアウト */
function logout_(token) {
  if (!token) return { ok: true };
  var hash = sha256_(token);
  return withLock_(function () {
    var dev = rows_(SHEETS.DEVICES).filter(function (r) { return r['トークンハッシュ'] === hash; })[0];
    if (dev) updateRow_(SHEETS.DEVICES, dev._row, { '有効': false });
    return { ok: true };
  });
}

/** コーチの全端末をログアウトさせる（管理者） */
function revokeDevices_(email, actor) {
  email = String(email || '').trim().toLowerCase();
  var n = 0;
  rows_(SHEETS.DEVICES).forEach(function (d) {
    if (String(d['メールアドレス']).toLowerCase() === email && bool_(d['有効'])) {
      updateRow_(SHEETS.DEVICES, d._row, { '有効': false });
      n++;
    }
  });
  if (n) logChanges_(SHEETS.DEVICES, email, { '有効な端末': n }, { '有効な端末': 0 }, actor);
  return n;
}

function deviceCounts_() {
  var counts = {};
  rows_(SHEETS.DEVICES).forEach(function (d) {
    if (!bool_(d['有効'])) return;
    var e = String(d['メールアドレス']).toLowerCase();
    var c = counts[e] = counts[e] || { all: 0, input: 0 };
    c.all++;
    if (normalizeKind_(d['種別']) === DEVICE_KIND_INPUT_) c.input++;
  });
  return counts;
}
