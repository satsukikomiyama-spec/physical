(function () {
  'use strict';

  // ====================================================================
  // 共通
  // ====================================================================
  var B = null;           // api_bootstrap の結果
  var app = document.getElementById('app');
  var charts = [];
  var leaveGuard = null;  // 未保存の入力がある画面で、離れる前に確認する関数

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  // ====================================================================
  // 通信（GAS の API）・ログイン情報・オフライン用の保存
  // ====================================================================
  var CFG = window.APP_CONFIG || {};
  var API_URL = new URLSearchParams(location.search).get('api') || CFG.apiUrl || '';
  var AUTH_KEY = 'mp:auth';
  var CACHE_PREFIX = 'mp:cache:';
  var CACHE_INDEX = 'mp:cacheIndex';
  var OUTBOX_KEY = 'mp:outbox';
  var READ_FNS = { api_bootstrap: 1, api_getEntry: 1, api_getReport: 1, api_getPlayerDetail: 1 };
  var online = true;
  var staleAt = null;

  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function load(key) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  }
  function getAuth() { return load(AUTH_KEY); }
  /** 入力専用の端末（個人のスマホ）か。読み込んだデータを端末に残さない */
  function isInputOnly() { var a = getAuth(); return !!(a && a.inputOnly); }
  // 読み込みデータの一時保存先：入力専用の端末はアプリを閉じると消える sessionStorage
  function cacheStorage() { try { return isInputOnly() ? sessionStorage : localStorage; } catch (e) { return localStorage; } }
  function cacheSet(key, value) {
    try { cacheStorage().setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function cacheGet(key) {
    try { var v = cacheStorage().getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  }
  function cacheRemove(key) { try { cacheStorage().removeItem(key); } catch (e) {} }
  /** 端末に残した読み込みデータを全部消す */
  function clearReadCache() {
    [localStorage, window.sessionStorage].forEach(function (st) {
      try { Object.keys(st).forEach(function (k) { if (k.indexOf(CACHE_PREFIX) === 0 || k === CACHE_INDEX) st.removeItem(k); }); } catch (e) {}
    });
  }

  function netError(msg) { var e = new Error(msg); e.network = true; return e; }

  /** API を1回呼ぶ。通信できないときは e.network = true のエラー */
  function rawCall(fn, args, token) {
    if (!API_URL) return Promise.reject(new Error('API の URL が設定されていません（config.js）'));
    var a = getAuth();
    return fetch(API_URL, {
      method: 'POST', redirect: 'follow', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ fn: fn, args: args || [], token: token !== undefined ? token : (a && a.token) })
    }).catch(function () {
      throw netError('通信できませんでした。電波の良い場所でもう一度お試しください');
    }).then(function (r) {
      if (!r.ok) throw netError('サーバーに接続できませんでした（' + r.status + '）');
      return r.json().catch(function () { throw netError('サーバーの応答を読めませんでした'); });
    }).then(function (j) {
      if (!j.ok) { var e = new Error(j.error || 'エラーが発生しました'); e.code = j.code || ''; throw e; }
      return j.result;
    });
  }

  function cacheKey(fn, args) { return CACHE_PREFIX + fn + ':' + JSON.stringify(args); }
  function cachePut(key, res) {
    var idx = cacheGet(CACHE_INDEX) || [];
    idx = idx.filter(function (k) { return k !== key; });
    idx.push(key);
    while (idx.length > 40) cacheRemove(idx.shift());
    if (!cacheSet(key, { at: Date.now(), res: res })) {
      // 容量不足なら古いものから消してもう一度
      while (idx.length > 5) cacheRemove(idx.shift());
      cacheSet(key, { at: Date.now(), res: res });
    }
    cacheSet(CACHE_INDEX, idx);
  }

  /** 画面から呼ぶ API。読み込み系は通信できないとき端末に残した最後のデータを返す */
  function api(fn) {
    var args = Array.prototype.slice.call(arguments, 1);
    var key = cacheKey(fn, args);
    return rawCall(fn, args).then(function (res) {
      if (READ_FNS[fn]) cachePut(key, res);
      setOnline(true);
      return res;
    }).catch(function (e) {
      if (e.code === 'AUTH') { authLost(e.message); throw e; }
      if (e.network) {
        setOnline(false);
        if (READ_FNS[fn]) {
          var c = cacheGet(key);
          if (c) { staleAt = c.at; updateNetBar(); return c.res; }
          throw netError('通信できず、この画面のデータも端末に残っていません。電波の良い場所で開いてください');
        }
      }
      throw e;
    });
  }

  function setOnline(v) {
    if (v) staleAt = null;
    if (online !== v) { online = v; }
    updateNetBar();
    if (v) flushOutbox();
  }

  function errText(e) {
    var m = e && e.message ? e.message : String(e);
    if (m === '' || /Failed to fetch|NetworkError/i.test(m)) m = '通信できませんでした。電波の良い場所でもう一度お試しください';
    return m.replace(/^Error:\s*/, '').replace(/^Exception:\s*/, '');
  }

  // ---------- 送信待ち（電波がないときの保存） ----------
  function outbox() { return load(OUTBOX_KEY) || []; }
  function queueSave(draftKey, sessionId, entries, label) {
    var list = outbox().filter(function (x) { return x.draftKey !== draftKey; });
    list.push({ draftKey: draftKey, sessionId: sessionId, entries: entries, label: label, at: Date.now() });
    store(OUTBOX_KEY, list);
    updateNetBar();
  }
  function queuedFor(draftKey) {
    return outbox().filter(function (x) { return x.draftKey === draftKey; })[0] || null;
  }
  function removeQueued(draftKey) {
    store(OUTBOX_KEY, outbox().filter(function (x) { return x.draftKey !== draftKey; }));
    updateNetBar();
  }
  var flushing = null;
  /** 送信待ちを順に送る。送れたものは端末の一時保存も消す */
  function flushOutbox() {
    if (flushing) return flushing;
    var list = outbox();
    if (!list.length || !getAuth()) return Promise.resolve({ sent: 0 });
    var sent = 0, failed = 0;
    flushing = list.reduce(function (p, item) {
      return p.then(function (stop) {
        if (stop) return true;
        return rawCall('api_saveRecords', [item.sessionId, item.entries]).then(function () {
          removeQueued(item.draftKey);
          try { localStorage.removeItem(item.draftKey); } catch (e) {}
          sent++;
          return false;
        }).catch(function (e) {
          if (e.network) { online = false; return true; }
          if (e.code === 'AUTH') { authLost(e.message); return true; }
          // 内容のエラー：送信待ちから外し、一時保存は残す（画面を開くと復元されるので直して保存し直す）
          removeQueued(item.draftKey);
          failed++;
          toast('送信できなかった入力があります（' + (item.label || '') + '）：' + errText(e), 'err');
          return false;
        });
      });
    }, Promise.resolve(false)).then(function () {
      flushing = null;
      if (sent) {
        online = true;
        toast('送信待ちだった入力を送信しました（' + sent + '件）');
        reloadBoot().catch(function () {});
        if (E && !queuedFor(E.draftKey) && location.hash.indexOf('#entry') === 0) {
          leaveGuard = null;
          loadEntry(E.sessionId, E.mode, E.mode === 'item' ? E.code : E.playerId);
        }
      }
      updateNetBar();
      return { sent: sent, failed: failed };
    });
    return flushing;
  }

  function updateNetBar() {
    var bar = document.getElementById('netbar');
    if (!bar) return;
    var n = outbox().length;
    var parts = [];
    if (!online || staleAt) {
      parts.push('オフライン' + (staleAt ? '：' + new Date(staleAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' 時点のデータを表示中' : ''));
    }
    if (n) parts.push('送信待ち ' + n + '件（電波が戻ると自動で送信）');
    if (!parts.length) { bar.style.display = 'none'; bar.innerHTML = ''; return; }
    bar.style.display = 'flex';
    bar.innerHTML = '<span>' + esc(parts.join('　')) + '</span>' + (n ? '<button class="btn small" id="flushnow">今すぐ送信</button>' : '');
    var b = document.getElementById('flushnow');
    if (b) b.addEventListener('click', function () {
      b.disabled = true;
      flushOutbox().then(function (r) {
        if (!r.sent && outbox().length) toast('まだ通信できません。電波の良い場所で押してください', 'err');
      });
    });
  }
  window.addEventListener('online', function () { flushOutbox(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) flushOutbox(); });
  setInterval(function () { if (outbox().length) flushOutbox(); }, 60000);
  var toastTimer = null;
  function toast(msg, kind) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.className = kind === 'err' ? 'err' : 'ok';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ''; }, kind === 'err' ? 6000 : 2500);
  }
  function fmt(n, d) {
    var v = Calc.toNum(n);
    if (v === null) return '—';
    return d === undefined ? String(Calc.roundTo(v, 2)) : v.toFixed(d);
  }
  function kg1(n) { return Calc.toNum(n) === null ? '—' : fmt(n, 1); }
  function mdy(dateStr) {
    if (!dateStr) return '';
    var d = Calc.parseDate(dateStr);
    return (d.getMonth() + 1) + '/' + d.getDate();
  }
  function ymd(dateStr) {
    if (!dateStr) return '';
    var d = Calc.parseDate(dateStr);
    var w = '日月火水木金土'.charAt(d.getDay());
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + '（' + w + '）';
  }
  function mkEst(valueType) {
    if (valueType === '推定') return '<span class="mk" title="推定値">推</span>';
    if (valueType === '実測') return '<span class="mk" title="実測値">実</span>';
    return '';
  }
  function diffTxt(d, unit, digits) {
    var v = Calc.toNum(d);
    if (v === null) return '';
    if (Math.abs(v) < 1e-9) return '±0' + (unit || '');
    var s = digits === undefined ? String(Calc.roundTo(Math.abs(v), 2)) : Math.abs(v).toFixed(digits);
    return (v > 0 ? '⇑+' : '⇓−') + s + (unit || '');
  }
  function itemByCode(code) {
    for (var i = 0; i < B.items.length; i++) if (B.items[i].code === code) return B.items[i];
    return null;
  }
  function enabledItems() { return B.items.filter(function (it) { return it.enabled; }); }
  function big3Items() { return enabledItems().filter(function (it) { return it.big3; }); }
  function sessionById(id) {
    for (var i = 0; i < B.sessions.length; i++) if (B.sessions[i].id === id) return B.sessions[i];
    return null;
  }
  function latestSessionId() {
    var past = B.sessions.filter(function (s) { return s.date <= B.today; });
    return (past[0] || B.sessions[B.sessions.length - 1] || {}).id || '';
  }
  function playerById(id) {
    for (var i = 0; i < B.players.length; i++) if (B.players[i].id === id) return B.players[i];
    return null;
  }
  function gradeLabel(g) { return g ? g + '年' : ''; }
  function sessionOptions(selected) {
    return B.sessions.map(function (s) {
      return '<option value="' + esc(s.id) + '"' + (s.id === selected ? ' selected' : '') + '>' +
        esc(ymd(s.date)) + ' ' + esc(s.type || '') + '</option>';
    }).join('');
  }
  function go(hash) { location.hash = hash; }
  function setTitle(t) { document.title = t + ' | フィジカル測定'; }
  function destroyCharts() {
    charts.forEach(function (c) { try { c.destroy(); } catch (e) {} });
    charts = [];
  }
  function loading() { app.innerHTML = '<div class="loading">読み込み中…</div>'; }
  function showError(e) {
    app.innerHTML = '<div class="warn">' + esc(errText(e)) + '</div><p><a class="btn" href="#home">ホームへ</a></p>';
  }
  function reloadBoot() {
    return api('api_bootstrap').then(function (b) { B = b; return b; });
  }

  function modal(html, onMount) {
    var bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal" role="dialog" aria-modal="true">' + html + '</div>';
    document.body.appendChild(bg);
    function close() { if (bg.parentNode) bg.parentNode.removeChild(bg); }
    bg.addEventListener('click', function (ev) { if (ev.target === bg) close(); });
    if (onMount) onMount(bg.querySelector('.modal'), close);
    return close;
  }

  // ====================================================================
  // ルーター
  // ====================================================================
  var routes = {};
  var INPUT_ONLY_ROUTES = { home: 1, 'session-new': 1, entry: 1, 'entry-player': 1, report: 1, print: 1, logout: 1 };
  var lastHash = location.hash;
  function route() {
    if (leaveGuard && !leaveGuard()) {
      history.replaceState(null, '', lastHash || '#home');
      return;
    }
    leaveGuard = null;
    lastHash = location.hash;
    destroyCharts();
    var parts = location.hash.replace(/^#/, '').split('/').map(decodeURIComponent);
    var name = parts[0] || 'home';
    var fn = routes[name] || routes.home;
    if (B && B.user.inputOnly && !INPUT_ONLY_ROUTES[name] && routes[name]) {
      app.innerHTML = '<h1>入力専用の端末です</h1><div class="warn">この画面は部の iPad で見てください。この端末では測定の入力だけができます。</div><p><a class="btn" href="#home">ホームへ</a></p>';
      return;
    }
    window.scrollTo(0, 0);
    try { fn.apply(null, parts.slice(1)); } catch (e) { showError(e); }
  }
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', function (ev) {
    if (leaveGuard && leaveGuard.dirty && leaveGuard.dirty()) { ev.preventDefault(); ev.returnValue = ''; }
  });

  // ====================================================================
  // S1 ホーム
  // ====================================================================
  routes.home = function () {
    setTitle('ホーム');
    var h = B.home;
    var latest = h.latest;
    var sid = latest ? latest.session.id : latestSessionId();
    var html = '<h1>ホーム</h1>';
    html += '<div class="grid2">';
    html += '<div class="card"><div class="muted small">次回測定日</div><div class="stat">' +
      (h.next ? esc(mdy(h.next.date)) : (h.nextPlanned ? esc(mdy(h.nextPlanned)) : '—')) + '</div>' +
      '<div class="tiny muted">' + (h.next ? '作成済み' : (h.nextPlanned ? '予定（直近＋' + esc(B.settings.measure_interval_days) + '日）' : '測定日がまだありません')) + '</div></div>';
    html += '<div class="card"><div class="muted small">直近の測定日</div><div class="stat">' +
      (latest ? esc(mdy(latest.session.date)) : '—') + '</div>' +
      (latest ? '<div class="tiny muted">未入力の選手 <b>' + latest.missing + '</b> / ' + latest.total + '人</div>' : '') + '</div>';
    html += '</div>';
    if (latest && latest.missing && latest.missingNames.length) {
      html += '<details class="card small"><summary>未入力の選手（' + latest.missing + '人）</summary>' +
        esc(latest.missingNames.join('、')) + '</details>';
    }
    html += '<div class="menu">';
    html += '<a class="btn primary" href="#session-new">測定日の作成<span style="color:#dfe7f7">新しい測定日</span></a>';
    html += '<a class="btn" href="#entry/' + esc(sid) + '">種目別入力<span>測定当日はこちら</span></a>';
    html += '<a class="btn" href="#entry-player/' + esc(sid) + '">選手別入力<span>欠席者の後日入力</span></a>';
    var rsid = h.report ? h.report.id : sid;
    if (!B.user.inputOnly) html += '<a class="btn" href="#players">選手一覧・詳細<span>推移グラフ</span></a>';
    html += '<a class="btn" href="#report/' + esc(rsid) + '">目標・練習重量<span>' + (B.user.inputOnly ? '練習の記録' : '上書き・調整・練習の記録') + '</span></a>';
    html += '<a class="btn" href="#print/' + esc(rsid) + '">印刷用一覧<span>A4横・PDF</span></a>';
    if (B.user.isAdmin) html += '<a class="btn" href="#admin">名簿・設定<span>管理者のみ</span></a>';
    html += '</div>';
    if (B.sessions.length) {
      html += '<h2>測定日</h2><div class="list">';
      B.sessions.slice(0, 8).forEach(function (s) {
        html += '<a class="item" href="#entry/' + esc(s.id) + '"><span>' + esc(ymd(s.date)) + ' <span class="muted small">' +
          esc(s.type) + '・' + esc(s.mode) + (s.height ? '・身長' : '') + '</span></span><span>›</span></a>';
      });
      html += '</div>';
    }
    if (B.user.inputOnly) {
      html += '<div class="notice small" style="margin-top:16px">この端末は<b>入力専用</b>です。目標・練習重量と印刷用一覧は見られます。体重・記録の推移・グラフは部の iPad で見てください。見たデータはアプリを閉じるとこの端末から消えます。</div>';
    }
    html += '<p class="tiny muted" style="margin-top:24px">' + esc(B.user.name) + '（' + esc(B.user.email) + '）でログイン中　<a href="#logout">この端末をログアウト</a></p>';
    if (!B.players.length) {
      html += '<div class="warn">選手がまだ登録されていません。' + (B.user.isAdmin ? '<a href="#admin">名簿・設定</a>から登録してください。' : '管理者に登録を依頼してください。') + '</div>';
    }
    app.innerHTML = html;
  };

  // ====================================================================
  // S2 測定日の作成
  // ====================================================================
  function heightSuggestion(dateStr) {
    var interval = Calc.toNum(B.settings.height_interval_days) || 28;
    var last = null;
    B.sessions.forEach(function (s) { if (s.height && s.date < dateStr && (!last || s.date > last.date)) last = s; });
    if (!last) return { suggest: true, text: '身長の記録がまだないため、測定を提案します' };
    var days = Calc.daysBetween(last.date, dateStr);
    return { suggest: days >= interval, text: '前回の身長測定は ' + ymd(last.date) + '（' + days + '日前）。' +
      (days >= interval ? interval + '日以上空いているため測定を提案します' : '今回は測定なしを提案します') };
  }

  routes['session-new'] = function () {
    setTitle('測定日の作成');
    var today = B.today;
    var html = '<h1>測定日の作成</h1><div class="card">';
    html += '<label class="field"><span>測定日</span><input type="date" id="sd" value="' + esc(today) + '"></label>';
    html += '<label class="field"><span>区分</span><select id="st">' + B.choices.sessionType.map(function (t) {
      return '<option>' + esc(t) + '</option>'; }).join('') + '</select></label>';
    html += '<label class="field"><span>練習モード（この測定日から次の測定日までの練習重量）</span><select id="sm">' +
      B.choices.mode.map(function (m) {
        return '<option value="' + esc(m) + '"' + (m === B.settings.training_mode ? ' selected' : '') + '>' +
          esc(m) + (m === '冬季' ? '（週2回）' : '（週1回）') + '</option>'; }).join('') + '</select></label>';
    html += '<label class="check"><input type="checkbox" id="sh"> 身長を測定する</label>';
    html += '<div class="notice" id="shnote"></div>';
    html += '<label class="field"><span>実施条件（場所・時間帯・練習前後・使用器具など）</span><textarea id="sc" placeholder="例：トレーニング室、練習前、ラックA"></textarea></label>';
    html += '<button class="btn primary block" id="create">作成して入力へ</button></div>';
    app.innerHTML = html;
    var sd = document.getElementById('sd');
    function upd() {
      var s = heightSuggestion(sd.value);
      document.getElementById('sh').checked = s.suggest;
      document.getElementById('shnote').textContent = s.text + '（手動で変更できます）';
    }
    sd.addEventListener('change', upd);
    upd();
    document.getElementById('create').addEventListener('click', function () {
      var btn = this;
      btn.disabled = true;
      api('api_createSession', {
        date: sd.value, type: document.getElementById('st').value, mode: document.getElementById('sm').value,
        height: document.getElementById('sh').checked, conditions: document.getElementById('sc').value
      }).then(function (s) {
        return reloadBoot().then(function () { toast(ymd(s.date) + ' を作成しました'); go('entry/' + s.id); });
      }).catch(function (e) { btn.disabled = false; toast(errText(e), 'err'); });
    });
  };

  // ====================================================================
  // S3・S4 測定入力
  // ====================================================================
  var E = null;

  function entryKey(pid, code) { return pid + '|' + code; }

  function blankEntry(pid, code) {
    return { playerId: pid, itemCode: code, recordId: '', value: '', weight: '', reps: '', valueType: '推定',
      reason: '', form: '', aids: '', note: '' };
  }
  function entryFromRecord(rec) {
    return {
      playerId: rec.playerId, itemCode: rec.itemCode, recordId: rec.id,
      value: rec.value === null ? '' : String(rec.value), weight: rec.weight === null ? '' : String(rec.weight),
      reps: rec.reps === null ? '' : String(rec.reps), valueType: rec.valueType || '推定', reason: rec.reason || '',
      form: rec.form || '', aids: rec.aids || '', note: rec.note || ''
    };
  }
  var ENTRY_FIELDS = ['value', 'weight', 'reps', 'valueType', 'reason', 'form', 'aids', 'note'];
  function sameEntry(a, b) {
    return ENTRY_FIELDS.every(function (f) {
      var x = a[f] === undefined || a[f] === null ? '' : String(a[f]).trim();
      var y = b[f] === undefined || b[f] === null ? '' : String(b[f]).trim();
      if (f === 'valueType') { x = x || '推定'; y = y || '推定'; }
      if (x !== '' && y !== '' && !isNaN(Number(x)) && !isNaN(Number(y))) return Number(x) === Number(y);
      return x === y;
    });
  }
  function isDirty(k) { return E && E.values[k] && !sameEntry(E.values[k], E.orig[k]); }
  function dirtyKeys() { return E ? Object.keys(E.values).filter(isDirty) : []; }

  function visibleItemsFor(session) {
    return enabledItems().filter(function (it) { return it.code !== 'height' || session.height; });
  }

  function loadEntry(sessionId, mode, sel) {
    if (!sessionId) {
      app.innerHTML = '<h1>測定入力</h1><div class="warn">測定日がありません。</div><a class="btn primary" href="#session-new">測定日を作成</a>';
      return;
    }
    loading();
    api('api_getEntry', sessionId).then(function (data) {
      var items = visibleItemsFor(data.session);
      E = { sessionId: sessionId, mode: mode, data: data, values: {}, orig: {}, items: items };
      if (mode === 'item') {
        E.code = sel && items.some(function (it) { return it.code === sel; }) ? sel : (items[0] || {}).code;
        E.draftKey = 'draft:' + sessionId + ':item:' + E.code;
      } else {
        var pids = data.players.map(function (p) { return p.id; });
        E.playerId = sel && pids.indexOf(sel) >= 0 ? sel : pids[0];
        E.draftKey = 'draft:' + sessionId + ':player:' + E.playerId;
      }
      rowsForEntry().forEach(function (r) {
        var k = entryKey(r.player.id, r.item.code);
        var ent = data.entries[k];
        var base = ent && ent.records.length ? entryFromRecord(ent.records[0]) : blankEntry(r.player.id, r.item.code);
        E.orig[k] = base;
        E.values[k] = JSON.parse(JSON.stringify(base));
      });
      var restored = restoreDraft();
      renderEntry(restored);
      leaveGuard = function () {
        if (!dirtyKeys().length || queuedFor(E.draftKey)) return true;
        return confirm('保存していない入力があります（この端末に一時保存されています）。画面を移動しますか？');
      };
      leaveGuard.dirty = function () { return dirtyKeys().length > 0; };
    }).catch(showError);
  }

  function rowsForEntry() {
    var out = [];
    if (E.mode === 'item') {
      var it = itemByCode(E.code);
      if (!it) return out;
      E.data.players.forEach(function (p) { out.push({ player: p, item: it }); });
    } else {
      var p = E.data.players.filter(function (x) { return x.id === E.playerId; })[0];
      if (!p) return out;
      E.items.forEach(function (item) { out.push({ player: p, item: item }); });
    }
    return out;
  }

  function saveDraft() {
    var dk = dirtyKeys();
    try {
      if (!dk.length) { localStorage.removeItem(E.draftKey); return; }
      var d = { savedAt: new Date().toISOString(), values: {} };
      dk.forEach(function (k) { d.values[k] = E.values[k]; });
      localStorage.setItem(E.draftKey, JSON.stringify(d));
    } catch (e) { /* localStorage が使えない端末では一時保存しない */ }
  }
  function restoreDraft() {
    var n = 0;
    try {
      var raw = localStorage.getItem(E.draftKey);
      if (!raw) return 0;
      var d = JSON.parse(raw);
      Object.keys(d.values || {}).forEach(function (k) {
        if (E.values[k] && !sameEntry(d.values[k], E.orig[k])) {
          var v = d.values[k];
          v.recordId = E.orig[k].recordId; // サーバー側の最新の記録IDを使う
          E.values[k] = v;
          n++;
        }
      });
    } catch (e) { n = 0; }
    return n;
  }

  function prevLine(prev, item) {
    if (!prev) return '前回の記録なし';
    if (item.inputType === '単一値') return '前回（' + mdy(prev.date) + '） ' + fmt(prev.raw !== null ? prev.raw : prev.value) + esc(item.unit);
    if (prev.valueType === '実測') return '前回（' + mdy(prev.date) + '） 実測 ' + kg1(prev.value) + 'kg';
    return '前回（' + mdy(prev.date) + '） ' + fmt(prev.weight) + 'kg×' + fmt(prev.reps) + '回 → 推定' + kg1(prev.value) + 'kg';
  }

  function liveHtml(k, item) {
    var v = E.values[k];
    var ent = E.data.entries[k];
    var prev = ent ? ent.prev : null;
    if (v.reason) return '<span class="muted">未実施：' + esc(v.reason) + '（値は保存しません）</span>';
    var out = '';
    if (item.inputType === '単一値') {
      var val = Calc.toNum(v.value);
      if (val === null) return '';
      out = '<b>' + esc(fmt(val)) + '</b>' + esc(item.unit);
      if (prev) out += ' <span class="diff">前回比 ' + diffTxt(Calc.change(val, prev.value).diff, item.unit) + '</span>';
      return out;
    }
    var w = Calc.toNum(v.weight);
    if (w === null) return '';
    var cur;
    if (v.valueType === '実測') {
      cur = Calc.round1(w);
      out = '実測 <b>' + kg1(cur) + '</b>kg';
    } else {
      var est = Calc.estimate1RM(w, v.reps, B.settings);
      if (est.excluded) return '<span>回数が多いため推定対象外（記録は保存されます）</span>';
      if (est.value === null) return '<span class="muted">回数を入力してください</span>';
      cur = est.value;
      out = '推定1RM <b>' + kg1(cur) + '</b>kg' + mkEst('推定');
    }
    if (prev) out += ' <span class="diff">前回比 ' + diffTxt(Calc.change(cur, prev.value).diff, 'kg') + '</span>';
    if (prev && ((v.form || '') !== (prev.form || '') || (v.aids || '') !== (prev.aids || ''))) {
      out += '<div class="tiny">※フォーム条件・補助具が前回と違います（単純比較に注意）</div>';
    }
    return out;
  }

  function rowHtml(r) {
    var p = r.player, item = r.item;
    var k = entryKey(p.id, item.code);
    var v = E.values[k];
    var ent = E.data.entries[k];
    var title = E.mode === 'item'
      ? '<span class="name">' + esc(p.name) + '</span><span class="muted small">' + esc(gradeLabel(p.grade)) + ' ' + esc(p.position || '') + (p.status !== '在籍' ? '・' + esc(p.status) : '') + '</span>'
      : '<span class="name">' + esc(item.name) + '</span><span class="muted small">' + esc(item.unit) + '</span>';
    var others = ent && ent.records.length > 1 ? '<div class="tiny muted">この日は他に' + (ent.records.length - 1) + 'セットの記録があります（代表値は推定1RMが最も高い記録）</div>' : '';
    var h = '<div class="erow' + (v.reason ? ' absent' : '') + (isDirty(k) ? ' dirty' : '') + '" id="row-' + esc(k) + '">';
    h += '<div class="who">' + title + '</div>';
    if (!B.user.inputOnly) h += '<div class="prev">' + esc(prevLine(ent ? ent.prev : null, item)) + '</div>';
    var dis = v.reason ? ' disabled' : '';
    if (item.inputType === '単一値') {
      h += '<div class="inputs single"><div class="unit-in"><input type="text" inputmode="decimal" autocomplete="off" aria-label="' + esc(item.name) + '" data-k="' + esc(k) + '" data-f="value" value="' + esc(v.value) + '" placeholder="' + esc(item.name) + '"' + dis + '><i>' + esc(item.unit) + '</i></div></div>';
    } else {
      h += '<div class="inputs">' +
        '<div class="unit-in"><input type="text" inputmode="decimal" autocomplete="off" aria-label="重量" data-k="' + esc(k) + '" data-f="weight" value="' + esc(v.weight) + '" placeholder="重量"' + dis + '><i>kg</i></div>' +
        '<div class="unit-in"><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" aria-label="回数" data-k="' + esc(k) + '" data-f="reps" value="' + esc(v.valueType === '実測' ? '1' : v.reps) + '" placeholder="回数"' + (dis || (v.valueType === '実測' ? ' disabled' : '')) + '><i>回</i></div></div>';
    }
    h += '<div class="live" id="live-' + esc(k) + '">' + liveHtml(k, item) + '</div>';
    h += '<div class="tools"><select aria-label="未実施理由" data-k="' + esc(k) + '" data-f="reason"><option value="">実施</option>' +
      B.choices.reason.map(function (x) { return '<option' + (v.reason === x ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select></div>';
    var hasDetail = v.form || v.aids || v.note || v.valueType === '実測';
    h += '<details' + (hasDetail ? ' open' : '') + '><summary>詳細（' + (item.inputType === '重量×回数' ? 'フォーム条件・補助具・実測・' : '') + '備考）</summary>';
    if (item.inputType === '重量×回数') {
      h += '<label class="check"><input type="checkbox" data-k="' + esc(k) + '" data-f="valueType"' + (v.valueType === '実測' ? ' checked' : '') + '> 1RMを実測した（回数1で記録）</label>';
      h += '<label class="field"><span>フォーム条件（標準と違う場合のみ）</span><input type="text" data-k="' + esc(k) + '" data-f="form" value="' + esc(v.form) + '"></label>';
      h += '<label class="field"><span>補助具</span><input type="text" data-k="' + esc(k) + '" data-f="aids" value="' + esc(v.aids) + '" placeholder="ベルト、リストラップなど"></label>';
    }
    h += '<label class="field"><span>備考</span><input type="text" data-k="' + esc(k) + '" data-f="note" value="' + esc(v.note) + '"></label>';
    h += others + '</details></div>';
    return h;
  }

  function renderEntry(restored) {
    var s = E.data.session;
    var html = '<h1>' + (E.mode === 'item' ? '測定入力（種目別）' : '測定入力（選手別）') + '</h1>';
    html += '<div class="card"><label class="field" style="margin:0"><span>測定日</span><select id="esess">' + sessionOptions(E.sessionId) + '</select></label>';
    html += '<div class="tiny muted" style="margin-top:6px">' + esc(s.type) + '・' + esc(s.mode) + '・身長測定' + (s.height ? 'あり' : 'なし') +
      (s.conditions ? '・' + esc(s.conditions) : '') + '</div></div>';
    if (E.mode === 'item') {
      html += '<div class="chips">' + E.items.map(function (it) {
        return '<a class="chip' + (it.code === E.code ? ' on' : '') + '" href="#entry/' + esc(E.sessionId) + '/' + esc(it.code) + '">' + esc(it.name) + '</a>';
      }).join('') + '</div>';
      html += '<div class="tiny"><a href="#entry-player/' + esc(E.sessionId) + '">選手別入力に切り替え</a></div>';
    } else {
      html += '<label class="field"><span>選手</span><select id="eplayer">' + E.data.players.map(function (p) {
        return '<option value="' + esc(p.id) + '"' + (p.id === E.playerId ? ' selected' : '') + '>' + esc(gradeLabel(p.grade)) + ' ' + esc(p.name) + '</option>';
      }).join('') + '</select></label>';
      html += '<div class="tiny"><a href="#entry/' + esc(E.sessionId) + '">種目別入力に切り替え</a></div>';
    }
    var cur = itemByCode(E.code);
    if (E.mode === 'item' && cur && cur.inputType === '重量×回数' || E.mode === 'player') {
      html += '<div class="notice">正しいフォームで余力を少し残して終えた重量と回数を入力してください（推奨3〜8回）。限界まで追い込む必要はありません。' +
        (cur && cur.note && E.mode === 'item' ? '<br>標準フォーム：' + esc(cur.note) : '') + '</div>';
    }
    if (restored && queuedFor(E.draftKey)) {
      html += '<div class="warn" id="restored">送信待ちの入力 ' + restored + ' 件を表示しています。電波が戻ると自動で送信します。</div>';
    } else if (restored) {
      html += '<div class="warn" id="restored">送信していない入力を ' + restored + ' 件復元しました。内容を確認して保存してください。 <button class="btn small" id="discard">破棄する</button></div>';
    }
    var rows = rowsForEntry();
    if (!rows.length) html += '<div class="warn">表示する選手がいません。名簿に在籍中の選手を登録してください。</div>';
    html += '<div id="rows">' + rows.map(rowHtml).join('') + '</div>';
    html += '<div class="savebar"><div class="inner"><div class="status" id="sstatus"></div><button class="btn primary" id="save">保存</button></div></div>';
    app.innerHTML = html;
    updateSaveBar();

    document.getElementById('esess').addEventListener('change', function () {
      go((E.mode === 'item' ? 'entry/' : 'entry-player/') + this.value + (E.mode === 'item' ? '/' + E.code : ''));
    });
    var ep = document.getElementById('eplayer');
    if (ep) ep.addEventListener('change', function () { go('entry-player/' + E.sessionId + '/' + this.value); });
    var disc = document.getElementById('discard');
    if (disc) disc.addEventListener('click', function () {
      try { localStorage.removeItem(E.draftKey); } catch (e) {}
      leaveGuard = null;
      loadEntry(E.sessionId, E.mode, E.mode === 'item' ? E.code : E.playerId);
    });
    var rowsEl = document.getElementById('rows');
    rowsEl.addEventListener('input', onEntryInput);
    rowsEl.addEventListener('change', onEntryInput);
    document.getElementById('save').addEventListener('click', saveEntry);
  }

  function onEntryInput(ev) {
    var el = ev.target;
    var k = el.getAttribute('data-k');
    var f = el.getAttribute('data-f');
    if (!k || !f) return;
    var v = E.values[k];
    if (f === 'valueType') v.valueType = el.checked ? '実測' : '推定';
    else v[f] = el.value;
    var item = itemByCode(v.itemCode);
    var row = document.getElementById('row-' + k);
    if (f === 'reason' || f === 'valueType') {
      if (f === 'valueType' && v.valueType === '実測') v.reps = '1';
      var tmp = document.createElement('div');
      var p = E.data.players.filter(function (x) { return x.id === v.playerId; })[0];
      tmp.innerHTML = rowHtml({ player: p, item: item });
      row.parentNode.replaceChild(tmp.firstChild, row);
      row = document.getElementById('row-' + k);
    } else {
      document.getElementById('live-' + k).innerHTML = liveHtml(k, item);
    }
    row.classList.toggle('dirty', isDirty(k));
    saveDraft();
    updateSaveBar();
  }

  function updateSaveBar() {
    var n = dirtyKeys().length;
    var st = document.getElementById('sstatus');
    if (!st) return;
    var q = queuedFor(E.draftKey);
    if (q && n) st.innerHTML = '<b>' + n + '件</b> 送信待ち（電波が戻ると自動で送信）';
    else st.innerHTML = n ? '<b>' + n + '件</b> 未保存（端末に一時保存中）' : '<span class="muted">変更はありません</span>';
    document.getElementById('save').disabled = !n;
  }

  function entryWarnings(keys) {
    var list = [];
    keys.forEach(function (k) {
      var v = E.values[k];
      if (v.reason) return;
      var item = itemByCode(v.itemCode);
      var ent = E.data.entries[k];
      var prev = ent ? ent.prev : null;
      var p = playerById(v.playerId) || { name: v.playerId };
      var label = (E.mode === 'item' ? p.name : item.name) + '：';
      var msg = '';
      if (item.inputType === '単一値') {
        if (v.value !== '' && Calc.toNum(v.value) === null) msg = '数値ではありません';
        else msg = Calc.needsConfirm(v.value, prev ? prev.value : null, item.lower, item.upper, B.settings);
      } else if (v.weight !== '') {
        if (Calc.toNum(v.weight) === null) msg = '重量が数値ではありません';
        else if (v.valueType !== '実測' && (Calc.toNum(v.reps) === null || Calc.toNum(v.reps) < 1)) msg = '回数が入力されていません';
        else {
          msg = Calc.needsConfirm(v.weight, null, item.lower, item.upper, B.settings);
          if (!msg) {
            var cur = v.valueType === '実測' ? Calc.toNum(v.weight) : Calc.estimate1RM(v.weight, v.reps, B.settings).value;
            if (cur !== null) msg = Calc.needsConfirm(cur, prev ? prev.value : null, null, null, B.settings);
          }
        }
      }
      if (msg) list.push(label + msg);
    });
    return list;
  }

  function saveEntry() {
    var keys = dirtyKeys();
    if (!keys.length) return;
    var hard = entryWarnings(keys).filter(function (m) { return /数値ではありません|回数が入力されていません/.test(m); });
    if (hard.length) { alert('保存できません\n\n' + hard.join('\n')); return; }
    var warns = entryWarnings(keys);
    if (warns.length && !confirm('入力ミスではありませんか？\n\n' + warns.join('\n') + '\n\nこのまま保存しますか？')) return;
    var btn = document.getElementById('save');
    btn.disabled = true;
    btn.textContent = '保存中…';
    var payload = keys.map(function (k) { return E.values[k]; });
    var draftKey = E.draftKey;
    var label = ymd(E.data.session.date) + ' ' + (E.mode === 'item' ? (itemByCode(E.code) || {}).name : (playerById(E.playerId) || {}).name);
    saveDraft();
    // 先に送信待ちに入れてから送る：電波が切れても入力は消えず、戻ったら自動で送られる
    queueSave(draftKey, E.sessionId, payload, label);
    rawCall('api_saveRecords', [E.sessionId, payload]).then(function (res) {
      removeQueued(draftKey);
      try { localStorage.removeItem(draftKey); } catch (e) {}
      setOnline(true);
      toast('保存しました（追加' + res.added + '件・修正' + res.updated + '件）');
      leaveGuard = null;
      loadEntry(E.sessionId, E.mode, E.mode === 'item' ? E.code : E.playerId);
      reloadBoot().catch(function () {});
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = '保存';
      if (e.network) {
        online = false;
        updateNetBar();
        document.getElementById('sstatus').innerHTML = '<b>送信できませんでした。</b>入力は端末に残っていて、電波が戻ると自動で送信します';
        toast('電波がないため送信待ちにしました。電波が戻ると自動で送信します', 'err');
        return;
      }
      removeQueued(draftKey);
      if (e.code === 'AUTH') { authLost(e.message); return; }
      document.getElementById('sstatus').innerHTML = '<b style="color:var(--err)">保存できませんでした。</b>入力は残っています';
      toast('保存できませんでした：' + errText(e), 'err');
    });
  }

  routes.entry = function (sessionId, code) {
    setTitle('種目別入力');
    loadEntry(sessionId || latestSessionId(), 'item', code);
  };
  routes['entry-player'] = function (sessionId, pid) {
    setTitle('選手別入力');
    loadEntry(sessionId || latestSessionId(), 'player', pid);
  };

  // ====================================================================
  // S5 選手一覧・選手詳細
  // ====================================================================
  routes.players = function (showAll) {
    setTitle('選手一覧');
    var all = showAll === 'all';
    var list = B.players.filter(function (p) { return all || p.status === '在籍'; });
    var html = '<h1>選手一覧</h1><div class="chips"><a class="chip' + (all ? '' : ' on') + '" href="#players">在籍中</a>' +
      '<a class="chip' + (all ? ' on' : '') + '" href="#players/all">全員（引退・退部・卒業を含む）</a></div><div class="list">';
    list.forEach(function (p) {
      html += '<a class="item" href="#player/' + esc(p.id) + '"><span><b>' + esc(p.name) + '</b> <span class="muted small">' +
        esc(gradeLabel(p.grade)) + '・' + esc(p.position || '') + (p.status !== '在籍' ? '・' + esc(p.status) : '') + '</span></span><span>›</span></a>';
    });
    if (!list.length) html += '<div class="muted">選手がいません</div>';
    html += '</div>';
    app.innerHTML = html;
  };

  function summaryCard(label, s, unit, digits, better) {
    if (!s) return '<div class="card"><div class="muted small">' + esc(label) + '</div><div class="v">—</div></div>';
    var h = '<div class="card"><div class="muted small">' + esc(label) + '</div><div class="v">' + esc(fmt(s.current, digits)) + '<span class="small">' + esc(unit) + '</span></div>';
    function line(name, ch) {
      if (!ch) return '';
      var rate = ch.rate === null ? '' : '（' + (ch.rate > 0 ? '+' : ch.rate < 0 ? '−' : '±') + Math.abs(ch.rate).toFixed(1) + '%）';
      var tag = '';
      if (better === '小さい方が良い' && ch.diff < 0) tag = ' 目標方向';
      return '<div class="tiny">' + name + ' ' + diffTxt(ch.diff, unit, digits) + rate + tag + '</div>';
    }
    h += line('初回比', s.fromFirst) + line('前回比', s.fromPrev) + '</div>';
    return h;
  }

  routes.player = function (pid) {
    setTitle('選手詳細');
    loading();
    api('api_getPlayerDetail', pid).then(function (d) {
      var p = d.player;
      var html = '<h1>' + esc(p.name) + ' <span class="small muted">' + esc(p.kana || '') + '</span></h1>';
      html += '<div class="card"><dl class="kv"><dt>学年</dt><dd>' + esc(gradeLabel(p.grade)) + '（' + esc(p.entryYear) + '年度入学・' + esc(p.status) + '）</dd>' +
        '<dt>ポジション</dt><dd>' + esc(p.position || '') + (p.subPosition ? '（' + esc(p.subPosition) + '）' : '') + '</dd>' +
        '<dt>投打</dt><dd>' + esc(p.batting || '') + '</dd><dt>体重目標</dt><dd>' + esc(p.weightGoal || '') +
        (p.targetWeight ? '（目標 ' + esc(fmt(p.targetWeight, 1)) + 'kg）' : '') + '</dd>' +
        (p.note ? '<dt>備考</dt><dd>' + esc(p.note) + '</dd>' : '') + '</dl>' +
        '<div style="margin-top:8px"><a class="btn small" href="#entry-player/' + esc(latestSessionId()) + '/' + esc(p.id) + '">この選手の記録を入力</a></div></div>';
      if (!d.rows.length) {
        html += '<div class="muted">まだ記録がありません</div>';
        app.innerHTML = html;
        return;
      }
      html += '<h2>初回比・前回比</h2><div class="sumgrid">';
      var w = itemByCode('weight');
      if (w) html += summaryCard('体重', d.summary.weight, 'kg', 1);
      big3Items().forEach(function (it) { html += summaryCard(it.name + '（推定MAX）', d.summary[it.code], 'kg', 1); });
      html += summaryCard('BIG3合計', d.summary.big3, 'kg', 1);
      html += summaryCard('相対筋力', d.summary.relative, '倍', 2);
      enabledItems().forEach(function (it) {
        if (it.big3 || it.code === 'weight') return;
        html += summaryCard(it.name, d.summary[it.code], it.unit, it.code === 'height' ? 1 : undefined, it.better);
      });
      html += '</div>';
      html += '<h2>推移グラフ</h2>';
      html += '<div class="card"><h3>体重 <span class="small muted">体重目標：' + esc(p.weightGoal || '未設定') + '</span></h3><div class="chartbox"><canvas id="cw"></canvas></div></div>';
      html += '<div class="card"><h3>BIG3（推定MAX・合計は右軸）</h3><div class="chartbox" style="height:280px"><canvas id="cb"></canvas></div>' +
        '<div class="tiny muted">○中白＝推定値　●塗り＝実測値　▲＝採用目標（次回測定日の位置）</div></div>';
      html += '<div class="card"><h3>相対筋力（BIG3÷体重）</h3><div class="chartbox"><canvas id="cr"></canvas></div></div>';
      html += '<h2>測定履歴（新しい順）</h2><div class="hist">';
      d.rows.forEach(function (line) {
        html += '<div class="card"><div><b>' + esc(ymd(line.session.date)) + '</b> <span class="tiny muted">' + esc(line.session.type) + (line.session.conditions ? '・' + esc(line.session.conditions) : '') + '</span></div><div class="row">';
        enabledItems().forEach(function (it) {
          var r = line.items[it.code];
          if (!r) return;
          var val;
          if (r.status === 'absent') val = '未実施（' + esc(r.reason) + '）';
          else if (r.status === 'excluded') val = esc(fmt(r.weight)) + 'kg×' + esc(fmt(r.reps)) + ' 推定対象外';
          else if (it.inputType === '単一値') val = esc(fmt(r.value)) + esc(it.unit);
          else val = (r.valueType === '実測' ? '' : esc(fmt(r.weight)) + '×' + esc(fmt(r.reps)) + ' → ') + '<b>' + esc(kg1(r.value)) + '</b>' + mkEst(r.valueType) +
            (line.ratios[it.code] ? ' <span class="tiny muted">体重比' + esc(fmt(line.ratios[it.code], 2)) + '</span>' : '');
          if (r.condChanged) val += ' <span class="mk" title="測定条件が前回と違う">※</span>';
          html += '<div class="muted">' + esc(it.name) + '</div><div>' + val + '</div>';
        });
        html += '<div class="muted">BIG3合計</div><div>' + (line.big3.total !== null ? '<b>' + esc(kg1(line.big3.total)) + '</b>kg' + (line.big3.hasEstimate ? '<span class="mk">推定を含む</span>' : '') : esc(line.big3.label || '—')) + '</div>';
        html += '<div class="muted">相対筋力</div><div>' + (line.big3.relative !== null ? esc(fmt(line.big3.relative, 2)) + '倍' : '—') + '</div>';
        html += '</div></div>';
      });
      html += '</div><p class="tiny muted">推定値は重量と回数からの計算値であり、実際の最大重量とは異なります。※は測定条件（フォーム条件・補助具・実施条件）が前回と違う記録です。</p>';
      app.innerHTML = html;
      drawPlayerCharts(d);
    }).catch(showError);
  };

  // ---------- グラフ ----------
  var COLORS = ['#1f4e9c', '#b45309', '#15803d', '#7c3aed', '#be123c'];
  var POINT_STYLES = ['circle', 'rect', 'rectRot', 'crossRot', 'star'];

  function ts(dateStr) { return Calc.parseDate(dateStr).getTime(); }

  function spanAxis(values, minSpan) {
    var v = values.filter(function (x) { return x !== null && x !== undefined; });
    if (!v.length) return {};
    var lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    var pad = (hi - lo) * 0.1;
    lo -= pad; hi += pad;
    if (minSpan && hi - lo < minSpan) {
      var mid = (hi + lo) / 2;
      lo = mid - minSpan / 2; hi = mid + minSpan / 2;
    }
    return { min: Math.floor(lo), max: Math.ceil(hi) };
  }

  function baseOptions(xs, yAxis, extraScales) {
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var padX = Math.max((maxX - minX) * 0.05, 86400000 * 3);
    var scales = {
      x: { type: 'linear', min: minX - padX, max: maxX + padX,
        ticks: { maxTicksLimit: 6, callback: function (v) { var d = new Date(v); return (d.getMonth() + 1) + '/' + d.getDate(); } } },
      y: yAxis
    };
    Object.keys(extraScales || {}).forEach(function (k) { scales[k] = extraScales[k]; });
    return {
      responsive: true, maintainAspectRatio: false, animation: false, spanGaps: false,
      interaction: { mode: 'nearest', intersect: true },
      plugins: {
        legend: { labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 }, filter: function (l) { return !/目標$/.test(l.text); } } },
        tooltip: { callbacks: {
          title: function (items) { var r = items[0].raw; return r && r.x ? ymd(new Date(r.x)) : ''; },
          label: function (c) { var r = c.raw || {}; return c.dataset.label + '：' + (r.label || fmt(r.y)); }
        } }
      },
      scales: scales
    };
  }

  function pointColors(points, color) {
    return points.map(function (p) { return p && p.valueType === '推定' ? '#ffffff' : color; });
  }

  function drawPlayerCharts(d) {
    if (typeof Chart === 'undefined') {
      ['cw', 'cb', 'cr'].forEach(function (id) {
        var c = document.getElementById(id);
        if (c) c.parentNode.innerHTML = '<div class="muted small">グラフを読み込めませんでした（通信を確認してください）</div>';
      });
      return;
    }
    var rows = d.rows.slice().reverse();
    var xs = rows.map(function (l) { return ts(l.session.date); });
    var sessionsAsc = B.sessions.slice().reverse();
    function nextDateOf(dateStr) {
      for (var i = 0; i < sessionsAsc.length; i++) if (sessionsAsc[i].date > dateStr) return sessionsAsc[i].date;
      var dd = Calc.parseDate(dateStr); dd.setDate(dd.getDate() + (Calc.toNum(B.settings.measure_interval_days) || 14));
      return dd.getFullYear() + '-' + (dd.getMonth() + 1) + '-' + dd.getDate();
    }
    function condText(l, r) {
      var parts = [];
      if (r.form) parts.push('フォーム：' + r.form);
      if (r.aids) parts.push('補助具：' + r.aids);
      if (l.session.conditions) parts.push(l.session.conditions);
      return parts.length ? '（' + parts.join('／') + '）' : '';
    }

    // 体重
    var p = d.player;
    var wItem = itemByCode('weight') || {};
    var wPts = rows.map(function (l) {
      var r = l.items.weight;
      if (!r || r.status !== 'ok') return { x: ts(l.session.date), y: null };
      return { x: ts(l.session.date), y: r.value, valueType: '実測', label: fmt(r.value, 1) + 'kg' + condText(l, r) };
    });
    var wDatasets = [{ label: '体重', data: wPts, borderColor: COLORS[0], backgroundColor: COLORS[0],
      pointBackgroundColor: pointColors(wPts, COLORS[0]), pointRadius: 5, pointHoverRadius: 7, borderWidth: 2 }];
    var wVals = wPts.map(function (x) { return x.y; });
    if (p.targetWeight) {
      wDatasets.push({ label: '目標体重 ' + fmt(p.targetWeight, 1) + 'kg', data: [{ x: Math.min.apply(null, xs) - 86400000 * 30, y: p.targetWeight }, { x: Math.max.apply(null, xs) + 86400000 * 30, y: p.targetWeight }],
        borderColor: '#555', borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 });
      wVals.push(p.targetWeight);
    }
    var wSpan = spanAxis(wVals, wItem.minSpan || 10);
    charts.push(new Chart(document.getElementById('cw'), { type: 'line', data: { datasets: wDatasets },
      options: baseOptions(xs, { min: wSpan.min, max: wSpan.max, title: { display: true, text: 'kg' } }) }));

    // BIG3
    var bDatasets = [];
    var allVals = [];
    var gxs = xs.slice();
    big3Items().forEach(function (it, i) {
      var color = COLORS[i % COLORS.length];
      var pts = rows.map(function (l) {
        var r = l.items[it.code];
        if (!r || r.status !== 'ok') return { x: ts(l.session.date), y: null };
        allVals.push(r.value);
        return { x: ts(l.session.date), y: r.value, valueType: r.valueType,
          label: kg1(r.value) + 'kg（' + r.valueType + '）' + (r.valueType === '推定' ? ' ' + fmt(r.weight) + 'kg×' + fmt(r.reps) + '回' : '') + condText(l, r) };
      });
      bDatasets.push({ label: it.name, data: pts, borderColor: color, backgroundColor: color, pointStyle: POINT_STYLES[i % POINT_STYLES.length],
        pointBackgroundColor: pointColors(pts, color), pointBorderColor: color, pointBorderWidth: 2, pointRadius: 5, pointHoverRadius: 7, borderWidth: 2 });
      var goals = rows.filter(function (l) { return l.goals[it.code] && l.goals[it.code].adopted !== null; }).map(function (l) {
        var g = l.goals[it.code];
        var x = ts(nextDateOf(l.session.date));
        gxs.push(x);
        allVals.push(g.adopted);
        return { x: x, y: g.adopted, label: '目標 ' + kg1(g.adopted) + 'kg（' + g.judgment + '）' };
      });
      if (goals.length) bDatasets.push({ label: it.name + ' 目標', data: goals, showLine: false, pointStyle: 'triangle',
        pointRadius: 6, borderColor: color, backgroundColor: color, pointBackgroundColor: color });
    });
    var tPts = rows.map(function (l) {
      if (l.big3.total === null) return { x: ts(l.session.date), y: null };
      return { x: ts(l.session.date), y: l.big3.total, valueType: l.big3.hasEstimate ? '推定' : '実測',
        label: kg1(l.big3.total) + 'kg' + (l.big3.hasEstimate ? '（推定を含む）' : '') };
    });
    bDatasets.push({ label: 'BIG3合計（右軸）', data: tPts, yAxisID: 'y1', borderColor: '#444', backgroundColor: '#444', borderDash: [5, 4],
      pointBackgroundColor: pointColors(tPts, '#444'), pointBorderColor: '#444', pointRadius: 4, borderWidth: 2 });
    var bSpan = spanAxis(allVals, 50);
    var tSpan = spanAxis(tPts.map(function (x) { return x.y; }), 50);
    var minSpanBig3 = big3Items()[0] && big3Items()[0].minSpan;
    if (minSpanBig3) bSpan = spanAxis(allVals, minSpanBig3);
    charts.push(new Chart(document.getElementById('cb'), { type: 'line', data: { datasets: bDatasets },
      options: baseOptions(gxs, { min: bSpan.min, max: bSpan.max, title: { display: true, text: 'kg（種目）' } },
        { y1: { position: 'right', min: tSpan.min, max: tSpan.max, grid: { drawOnChartArea: false }, title: { display: true, text: 'kg（合計）' } } }) }));

    // 相対筋力
    var rPts = rows.map(function (l) {
      if (l.big3.relative === null) return { x: ts(l.session.date), y: null };
      return { x: ts(l.session.date), y: l.big3.relative, valueType: l.big3.hasEstimate ? '推定' : '実測',
        label: fmt(l.big3.relative, 2) + '倍（BIG3 ' + kg1(l.big3.total) + 'kg）' };
    });
    var rSpan = spanAxis(rPts.map(function (x) { return x.y; }), 0.5);
    charts.push(new Chart(document.getElementById('cr'), { type: 'line', data: { datasets: [{ label: '相対筋力', data: rPts,
      borderColor: COLORS[3], backgroundColor: COLORS[3], pointBackgroundColor: pointColors(rPts, COLORS[3]), pointBorderColor: COLORS[3],
      pointBorderWidth: 2, pointRadius: 5, borderWidth: 2 }] },
      options: baseOptions(xs, { min: rSpan.min !== undefined ? Math.floor(rSpan.min * 10) / 10 : undefined, max: rSpan.max, title: { display: true, text: '倍' } }) }));
  }

  // ====================================================================
  // S6 目標・練習重量
  // ====================================================================
  var R = null;

  function judgeMark(goal) {
    if (!goal) return '';
    if (goal.carried) return goal.judgment ? '<span class="mk" title="前回から引継ぎ">引</span>' : '';
    if (goal.judgment === '上書き') return '<span class="mk" title="上書き">上</span>';
    if (/据え置き/.test(goal.judgment || '')) return '<span class="mk" title="' + esc(goal.judgment) + '">据</span>';
    return '';
  }
  function planCell(pl) {
    return esc(kg1(pl.weight)) + 'kg ' + esc(pl.reps) + '×' + esc(pl.sets) + (pl.adjusted ? '<span class="mk" title="個別調整">調</span>' : '');
  }
  function currentCell(it) {
    if (it.status === 'absent') return '未実施（' + esc(it.reason) + '）';
    if (it.status === 'excluded') return esc(fmt(it.weight)) + 'kg×' + esc(fmt(it.reps)) + '（推定対象外）';
    if (it.status !== 'ok') return '記録なし';
    if (it.valueType === '実測') return '実測 ' + esc(kg1(it.value)) + 'kg';
    return esc(fmt(it.weight)) + 'kg×' + esc(fmt(it.reps));
  }

  routes.report = function (sessionId, code) {
    setTitle('目標・練習重量');
    sessionId = sessionId || reportSessionId();
    if (!sessionId) { app.innerHTML = '<h1>目標・練習重量</h1><div class="warn">測定日がありません</div>'; return; }
    loading();
    api('api_getReport', sessionId).then(function (rep) {
      R = rep;
      renderReport(sessionId, code);
    }).catch(showError);
  };

  function renderReport(sessionId, code) {
      var rep = R;
      var ro = !!(rep.inputOnly || B.user.inputOnly);
      var items = rep.items;
      code = code && items.some(function (i) { return i.code === code; }) ? code : (items[0] || {}).code;
      var html = '<h1>目標・練習重量</h1>';
      html += '<div class="card">' + reportSessionPicker('rsess', sessionId) +
        '<div class="tiny muted" style="margin-top:6px">練習モード：' + esc(rep.session.mode) + '　次回測定' + (rep.nextIsPlanned ? '予定' : '') + '日：' + esc(ymd(rep.nextDate)) + '</div></div>';
      if (!ro) html += '<div class="notice">次回目標はシステムの<b>提案</b>です。コーチの判断で選手ごとに上書きできます（理由の入力が必要）。練習重量も個別に調整できます。</div>';
      html += '<div class="chips">' + items.map(function (it) {
        return '<a class="chip' + (it.code === code ? ' on' : '') + '" href="#report/' + esc(sessionId) + '/' + esc(it.code) + '">' + esc(it.name) + '</a>';
      }).join('') + '</div>';
      if (rep.cycle.length) html += practiceSummary(rep, code);
      rep.rows.forEach(function (row) {
        var it = row.items[code];
        if (!it) return;
        var p = row.player;
        html += '<div class="card"><div style="display:flex;justify-content:space-between;gap:8px"><b>' + esc(p.name) + '</b><span class="tiny muted">' + esc(gradeLabel(p.grade)) + ' ' + esc(p.position || '') + '</span></div>';
        html += '<div class="small">今回 ' + currentCell(it) + (it.status === 'ok' ? ' → <b>' + esc(kg1(it.value)) + '</b>kg' + mkEst(it.valueType) + ' <span class="diff">' + diffTxt(it.diff, 'kg') + '</span>' : '') +
          (it.condChanged ? ' <span class="mk" title="測定条件が前回と違う">※</span>' : '') + '</div>';
        var g = it.goal;
        html += '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px"><div>次回目標 <span class="goal">' + (g.adopted !== null ? esc(kg1(g.adopted)) + '</span>kg' : '—</span>') + ' ' + judgeMark(g) +
          '<div class="tiny muted">' + esc(g.judgment || '') + (g.judgment === '上書き' && !ro ? '（自動提案 ' + esc(kg1(g.auto)) + 'kg・' + esc(g.reason) + '・' + esc(g.overrideBy) + '）' : '') +
          (g.judgment === '増加' || (g.autoJudgment === '増加' && g.judgment !== '上書き') ? '（＋' + esc(fmt(g.increment)) + 'kg）' : '') + '</div></div>' +
          (g.id && !ro ? '<button class="btn small" data-ov="' + esc(p.id) + '">上書き</button>' : '') + '</div>';
        if (it.plan.length) {
          var st = practiceState(it);
          html += '<div class="plan">' + it.plan.map(function (pl) { return stepButton(sessionId, p.id, code, pl, st); }).join('') + '</div>';
          if (st.finished) html += '<div class="ok-line small" style="margin-top:6px">' + st.total + '回目まで終了。<b>MAX 測定に進めます</b></div>';
          html += '<div style="margin-top:6px;display:flex;justify-content:space-between;align-items:center"><span class="tiny muted">' + (it.planCarried ? '前回の推定MAXから計算（今回は未実施）' : '') + '</span>' +
            (ro ? '' : '<button class="btn small" data-adj="' + esc(p.id) + '">練習重量を調整</button>') + '</div>';
        }
        html += '</div>';
      });
      if (!rep.rows.length) html += '<div class="muted">選手がいません</div>';
      app.innerHTML = html;
      var rs = document.getElementById('rsess');
      if (rs) rs.addEventListener('change', function () { go('report/' + this.value + '/' + code); });
      app.querySelectorAll('[data-step]').forEach(function (b) {
        b.addEventListener('click', function () { markStep(sessionId, code, b.getAttribute('data-step')); });
      });
      app.querySelectorAll('[data-ov]').forEach(function (b) {
        b.addEventListener('click', function () { openOverride(sessionId, b.getAttribute('data-ov'), code); });
      });
      app.querySelectorAll('[data-adj]').forEach(function (b) {
        b.addEventListener('click', function () { openAdjust(sessionId, b.getAttribute('data-adj'), code); });
      });
  }

  function reportSessionId() {
    return (B.home && B.home.report && B.home.report.id) || latestSessionId();
  }
  function reportSessionPicker(id, sessionId) {
    if (B.user.inputOnly) return '<div><span class="muted small">測定日</span> <b>' + esc(ymd((R || {}).session ? R.session.date : '')) + '</b></div>';
    return '<label class="field" style="margin:0"><span>測定日</span><select id="' + id + '">' + sessionOptions(sessionId) + '</select></label>';
  }
  // 練習の進み具合：何回目まで終わったか
  function practiceState(it) {
    var total = it.plan.length;
    var doneCount = it.plan.filter(function (pl) { return pl.done; }).length;
    var next = it.plan.filter(function (pl) { return !pl.done; })[0] || null;
    return { total: total, done: doneCount, next: next, finished: total > 0 && doneCount >= total };
  }
  function practiceSummary(rep, code) {
    var finished = [], counts = {};
    rep.rows.forEach(function (row) {
      var it = row.items[code];
      if (!it || !it.plan.length) return;
      var st = practiceState(it);
      if (st.finished) finished.push(row.player.name);
      else counts[st.next.n] = (counts[st.next.n] || 0) + 1;
    });
    var parts = Object.keys(counts).sort().map(function (n) { return '次は' + n + '回目：' + counts[n] + '人'; });
    return '<div class="card small"><b>練習の進み具合</b>' +
      '<div class="tiny muted">ウエイトをした日に、終わった回をタップして記録します。' + esc(String(rep.cycle.length)) + '回目まで終わった選手から MAX 測定に進みます（次回測定' + (rep.nextIsPlanned ? '予定' : '') + '日 ' + esc(ymd(rep.nextDate)) + '）。</div>' +
      (parts.length ? '<div style="margin-top:4px">' + esc(parts.join('　')) + '</div>' : '') +
      (finished.length ? '<div class="ok-line" style="margin-top:4px">MAX 測定に進める：<b>' + esc(finished.join('、')) + '</b></div>' : '') + '</div>';
  }
  function stepButton(sessionId, pid, code, pl, st) {
    var cls = 'step' + (pl.done ? ' done' : '') + (st.next && st.next.n === pl.n ? ' next' : '');
    return '<button class="' + cls + '" data-step="' + esc(pid) + '|' + esc(code) + '|' + pl.n + '">' +
      '<span class="tiny">' + pl.n + '回目 ' + Math.round(pl.pct * 1000) / 10 + '%' + (pl.done ? ' ✓' : (st.next && st.next.n === pl.n ? ' ← 次' : '')) + '</span><br>' + planCell(pl) +
      (pl.done ? '<span class="tiny done-date">' + esc(mdy(pl.done.date)) + ' 実施</span>' : '') + '</button>';
  }
  function markStep(sessionId, code, key) {
    var parts = key.split('|');
    var pid = parts[0], n = Number(parts[2]);
    var row = reportRow(pid);
    var pl = row.items[code].plan.filter(function (x) { return x.n === n; })[0];
    var done = !pl.done;
    if (!done && !confirm(row.player.name + ' の' + n + '回目の記録を取り消しますか？')) return;
    api('api_markPractice', sessionId, pid, code, n, done).then(function (r) {
      pl.done = r.done;
      toast(row.player.name + '：' + n + '回目を' + (done ? '終了にしました' : '取り消しました'));
      renderReport(sessionId, code);
    }).catch(function (e) { toast(errText(e), 'err'); });
  }

  function reportRow(pid) { return R.rows.filter(function (r) { return r.player.id === pid; })[0]; }

  function openOverride(sessionId, pid, code) {
    var row = reportRow(pid);
    var it = row.items[code];
    var g = it.goal;
    var item = itemByCode(code);
    modal('<h2 style="margin-top:0">目標の上書き</h2><div class="small">' + esc(row.player.name) + '・' + esc(item.name) + '<br>自動提案：' + esc(kg1(g.auto)) + 'kg（' + esc(g.autoJudgment || g.judgment) + '）</div>' +
      '<label class="field" style="margin-top:10px"><span>上書き目標（kg）</span><input type="text" inputmode="decimal" id="ovv" value="' + esc(g.override === null ? '' : g.override) + '"></label>' +
      '<label class="field"><span>理由（必須）</span><input type="text" id="ovr" value="' + esc(g.reason || '') + '" placeholder="例：フォーム改善を優先するため据え置き"></label>' +
      '<div class="grid2"><button class="btn" id="ovc">閉じる</button><button class="btn primary" id="ovs">上書きする</button></div>' +
      (g.override !== null ? '<button class="btn block" style="margin-top:8px" id="ovx">上書きを取り消す（自動提案に戻す）</button>' : ''),
    function (m, close) {
      m.querySelector('#ovc').addEventListener('click', close);
      m.querySelector('#ovs').addEventListener('click', function () {
        var v = m.querySelector('#ovv').value.trim();
        var reason = m.querySelector('#ovr').value.trim();
        if (Calc.toNum(v) === null) { alert('目標重量を数値で入力してください'); return; }
        if (!reason) { alert('上書きの理由を入力してください'); return; }
        this.disabled = true;
        api('api_overrideGoal', sessionId, pid, code, v, reason).then(function () {
          close(); toast('目標を上書きしました'); routes.report(sessionId, code);
        }).catch(function (e) { toast(errText(e), 'err'); });
      });
      var x = m.querySelector('#ovx');
      if (x) x.addEventListener('click', function () {
        api('api_overrideGoal', sessionId, pid, code, '', '').then(function () {
          close(); toast('上書きを取り消しました'); routes.report(sessionId, code);
        }).catch(function (e) { toast(errText(e), 'err'); });
      });
    });
  }

  function openAdjust(sessionId, pid, code) {
    var row = reportRow(pid);
    var it = row.items[code];
    var item = itemByCode(code);
    var opts = it.plan.map(function (pl) { return '<option value="' + pl.n + '">' + pl.n + '回目</option>'; }).join('');
    modal('<h2 style="margin-top:0">練習重量の調整</h2><div class="small">' + esc(row.player.name) + '・' + esc(item.name) + '（画面と印刷の表示を変え、記録に残します）</div>' +
      '<label class="field" style="margin-top:10px"><span>回目</span><select id="adn">' + opts + '</select></label>' +
      '<div class="grid2"><label class="field"><span>重量kg</span><input type="text" inputmode="decimal" id="adw"></label>' +
      '<label class="field"><span>回数</span><input type="text" inputmode="numeric" id="adr"></label></div>' +
      '<label class="field"><span>セット数</span><input type="text" inputmode="numeric" id="ads"></label>' +
      '<label class="field"><span>理由</span><input type="text" id="adm" placeholder="例：肩に違和感があるため軽め"></label>' +
      '<div class="tiny muted" id="adauto"></div>' +
      '<div class="grid2" style="margin-top:8px"><button class="btn" id="adc">閉じる</button><button class="btn primary" id="adsv">保存</button></div>' +
      '<button class="btn block" style="margin-top:8px" id="adx">この回の調整を取り消す</button>',
    function (m, close) {
      function fill() {
        var n = Number(m.querySelector('#adn').value);
        var pl = it.plan.filter(function (x) { return x.n === n; })[0];
        var auto = pl.auto || pl;
        m.querySelector('#adw').value = pl.weight;
        m.querySelector('#adr').value = pl.reps;
        m.querySelector('#ads').value = pl.sets;
        m.querySelector('#adm').value = pl.adjustReason || '';
        m.querySelector('#adauto').textContent = '自動計算：' + kg1(auto.weight) + 'kg ' + auto.reps + '×' + auto.sets;
      }
      m.querySelector('#adn').addEventListener('change', fill);
      fill();
      m.querySelector('#adc').addEventListener('click', close);
      function send(clear) {
        var n = Number(m.querySelector('#adn').value);
        api('api_saveAdjustment', sessionId, pid, code, n, clear ? '' : m.querySelector('#adw').value,
          m.querySelector('#adr').value, m.querySelector('#ads').value, m.querySelector('#adm').value)
          .then(function () { close(); toast(clear ? '調整を取り消しました' : '練習重量を調整しました'); routes.report(sessionId, code); })
          .catch(function (e) { toast(errText(e), 'err'); });
      }
      m.querySelector('#adsv').addEventListener('click', function () {
        if (Calc.toNum(m.querySelector('#adw').value) === null) { alert('重量を数値で入力してください'); return; }
        send(false);
      });
      m.querySelector('#adx').addEventListener('click', function () { send(true); });
    });
  }

  // ====================================================================
  // S7 印刷用一覧
  // ====================================================================
  routes.print = function (sessionId, layout) {
    setTitle('印刷用一覧');
    sessionId = sessionId || reportSessionId();
    layout = layout === 'wide' ? 'wide' : 'split';
    if (!sessionId) { app.innerHTML = '<h1>印刷用一覧</h1><div class="warn">測定日がありません</div>'; return; }
    loading();
    api('api_getReport', sessionId).then(function (rep) {
      R = rep;
      var html = '<div class="no-print"><h1>印刷用一覧</h1><div class="card">' + reportSessionPicker('psess', sessionId) +
        '<div class="chips"><a class="chip' + (layout === 'split' ? ' on' : '') + '" href="#print/' + esc(sessionId) + '/split">種目ごとに表を分ける</a>' +
        '<a class="chip' + (layout === 'wide' ? ' on' : '') + '" href="#print/' + esc(sessionId) + '/wide">種目を列で並べる</a></div>' +
        '<button class="btn primary block" onclick="window.print()">印刷する（A4横）</button>' +
        '<div class="tiny muted" style="margin-top:6px">印刷画面で「PDFとして保存」も選べます。スマホでは横向きにすると全体が見やすくなります。</div></div></div>';
      html += '<div class="printwrap">' + (layout === 'split' ? printSplit(rep) : printWide(rep)) + '</div>';
      app.innerHTML = html;
      var ps = document.getElementById('psess');
      if (ps) ps.addEventListener('change', function () { go('print/' + this.value + '/' + layout); });
    }).catch(showError);
  };

  function printHeader(rep) {
    return '<div class="phead"><b style="font-size:15px">野球部 フィジカル測定一覧</b><span>測定日：' + esc(ymd(rep.session.date)) + '（' + esc(rep.session.type) + '）</span>' +
      '<span>練習モード：' + esc(rep.session.mode) + '</span><span>次回測定' + (rep.nextIsPlanned ? '予定' : '') + '日：' + esc(ymd(rep.nextDate)) + '</span>' +
      (rep.session.conditions ? '<span>実施条件：' + esc(rep.session.conditions) + '</span>' : '') + '</div>';
  }
  function printFooter() {
    return '<div class="pfoot">推定値は重量と回数からの計算値であり、実際の最大重量とは異なる。　' +
      '凡例：<span class="mk">推</span>推定値 <span class="mk">実</span>実測値 <span class="mk">据</span>据え置き <span class="mk">上</span>コーチ上書き ' +
      '<span class="mk">引</span>前回から引継ぎ <span class="mk">調</span>練習重量を個別調整 <span class="mk">※</span>測定条件が前回と違う　⇑⇓は前回比。' +
      '次回目標は提案であり、コーチの判断で変更する。　練習はウエイトの日ごとに1回目から順に進め、✓は実施日。最後の回まで終わった選手から次の MAX 測定に進む。</div>';
  }
  function planPrintCell(pl, carried) {
    return planCell(pl) + (carried ? '<span class="mk">引</span>' : '') + (pl.done ? '<span class="sub">✓' + esc(mdy(pl.done.date)) + '</span>' : '');
  }
  function playerCell(p) {
    return esc(gradeLabel(p.grade)) + ' ' + esc(p.name) + '<span class="sub">' + esc(p.position || '') + '</span>';
  }
  function weightCell(row) {
    var w = row.weight;
    if (w.status === 'absent') return esc(w.reason) + '<span class="sub">' + esc(row.player.weightGoal || '') + '</span>';
    if (w.status !== 'ok') return '—<span class="sub">' + esc(row.player.weightGoal || '') + '</span>';
    return esc(fmt(w.value, 1)) + ' <span class="sub">' + esc(diffTxt(w.diff, '')) + ' ' + esc(row.player.weightGoal || '') + (w.direction === '目標方向' ? '・目標方向' : w.direction === '維持' ? '・幅内' : '') + '</span>';
  }
  function maxCell(it) {
    if (it.status !== 'ok') return it.status === 'excluded' ? '対象外' : '—';
    return esc(kg1(it.value)) + mkEst(it.valueType) + (it.condChanged ? '<span class="mk">※</span>' : '') + '<span class="sub">' + esc(diffTxt(it.diff, '')) + '</span>';
  }
  function historyCell(it) {
    if (!it.history.length) return '—';
    return it.history.map(function (h) { return esc(kg1(h.value)); }).join(' / ');
  }
  function goalCell(it) {
    var g = it.goal;
    if (g.adopted === null) return '—';
    return '<b>' + esc(kg1(g.adopted)) + '</b>' + judgeMark(g);
  }
  function big3Cell(row) {
    var b = row.big3;
    if (b.total === null) return esc(b.label || '—');
    return esc(kg1(b.total)) + (b.hasEstimate ? '<span class="mk">推</span>' : '') + ' <span class="sub">' + esc(diffTxt(b.diff, '')) + '</span>' +
      (b.relative === null || b.relative === undefined ? '' : '<span class="sub">相対 ' + esc(fmt(b.relative, 2)) + (b.relDiff !== null ? ' ' + esc(diffTxt(b.relDiff, '', 2)) : '') + '</span>');
  }
  function currentPrintCell(it) {
    if (it.status === 'absent') return esc(it.reason);
    if (it.status === 'none') return '—';
    if (it.valueType === '実測') return '実測' + esc(kg1(it.value));
    return esc(fmt(it.weight)) + 'kg×' + esc(fmt(it.reps));
  }

  function printSplit(rep) {
    var html = printHeader(rep);
    var ro = !!rep.inputOnly;
    rep.items.forEach(function (item, idx) {
      html += '<table class="ptable split' + (idx ? ' split-before' : '') + '"><caption>' + esc(item.name) + '</caption><thead><tr>' +
        '<th>選手</th>' + (ro ? '' : '<th>体重kg</th>') + '<th>今回の記録</th><th>推定MAX</th>' + (ro ? '' : '<th>過去の記録<span class="sub">直近3回</span></th>') + '<th>次回目標</th>' +
        rep.cycle.map(function (c) { return '<th>練習' + c.n + '回目<span class="sub">' + Math.round(c.pct * 1000) / 10 + '%</span></th>'; }).join('') +
        '<th>BIG3合計' + (ro ? '' : '<span class="sub">相対筋力</span>') + '</th></tr></thead><tbody>';
      rep.rows.forEach(function (row) {
        var it = row.items[item.code];
        html += '<tr><td class="pname">' + playerCell(row.player) + '</td>' + (ro ? '' : '<td class="num">' + weightCell(row) + '</td>') + '<td class="num">' + currentPrintCell(it) + '</td>' +
          '<td class="num">' + maxCell(it) + '</td>' + (ro ? '' : '<td class="num">' + historyCell(it) + '</td>') + '<td class="num">' + goalCell(it) + '</td>' +
          rep.cycle.map(function (c, i) { var pl = it.plan[i]; return '<td class="num">' + (pl ? planPrintCell(pl, it.planCarried) : '—') + '</td>'; }).join('') +
          '<td class="num">' + big3Cell(row) + '</td></tr>';
      });
      html += '</tbody></table>';
    });
    return html + printFooter();
  }

  function printWide(rep) {
    var html = printHeader(rep);
    var ro = !!rep.inputOnly;
    html += '<table class="ptable"><thead><tr><th rowspan="2">選手</th>' + (ro ? '' : '<th rowspan="2">体重kg</th>');
    rep.items.forEach(function (item) { html += '<th colspan="4">' + esc(item.name) + '</th>'; });
    html += '<th rowspan="2">BIG3合計<span class="sub">相対筋力</span></th></tr><tr>';
    var cyc = rep.cycle.map(function (c) { return c.n + '回目' + c.reps + '×' + c.sets; }).join(' / ');
    rep.items.forEach(function () {
      html += '<th>今回の記録</th><th>推定MAX<span class="sub">過去3回</span></th><th>次回目標</th><th>練習重量kg<span class="sub">' + esc(cyc) + '</span></th>';
    });
    html += '</tr></thead><tbody>';
    rep.rows.forEach(function (row) {
      html += '<tr><td class="pname">' + playerCell(row.player) + '</td>' + (ro ? '' : '<td class="num">' + weightCell(row) + '</td>');
      rep.items.forEach(function (item) {
        var it = row.items[item.code];
        html += '<td class="num">' + currentPrintCell(it) + '</td><td class="num">' + maxCell(it) + '<span class="sub">' + historyCell(it) + '</span></td>' +
          '<td class="num">' + goalCell(it) + '</td><td class="num">' + (it.plan.length ? it.plan.map(function (pl) {
            return esc(fmt(pl.weight)) + (pl.adjusted ? '<span class="mk">調</span>' : '') + (pl.done ? '✓' : '');
          }).join('/') + (it.planCarried ? '<span class="mk">引</span>' : '') : '—') + '</td>';
      });
      html += '<td class="num">' + big3Cell(row) + '</td></tr>';
    });
    html += '</tbody></table>';
    return html + printFooter();
  }

  // ====================================================================
  // S8 名簿・設定（管理者のみ）
  // ====================================================================
  routes.admin = function (tab) {
    setTitle('名簿・設定');
    if (!B.user.isAdmin) { app.innerHTML = '<h1>名簿・設定</h1><div class="warn">この画面は管理者のみ使えます</div>'; return; }
    tab = tab || 'players';
    var tabs = [['players', '選手'], ['coaches', 'コーチ'], ['settings', '設定'], ['items', '測定項目'], ['history', '変更履歴']];
    var html = '<h1>名簿・設定</h1><div class="chips">' + tabs.map(function (t) {
      return '<a class="chip' + (t[0] === tab ? ' on' : '') + '" href="#admin/' + t[0] + '">' + t[1] + '</a>';
    }).join('') + '</div><div id="adminbody"></div>';
    app.innerHTML = html;
    var body = document.getElementById('adminbody');
    ({ players: adminPlayers, coaches: adminCoaches, settings: adminSettings, items: adminItems, history: adminHistory })[tab](body);
  };

  function adminPlayers(body) {
    var fy = B.home.fiscalYear;
    var years = {};
    B.players.forEach(function (p) { if (p.status === '在籍') years[p.entryYear] = (years[p.entryYear] || 0) + 1; });
    var html = '<div class="notice">学年は入学年度から自動計算し、毎年4月1日に繰り上がります。現在は <b>' + fy + '年度</b>。<br>' +
      Object.keys(years).sort().map(function (y) {
        return esc(y) + '年度入学（在籍' + years[y] + '人）：今年度 ' + (fy - Number(y) + 1) + '年 → ' + (fy + 1) + '年度 ' + (fy - Number(y) + 2) + '年';
      }).join('<br>') + '</div>';
    html += '<div class="grid2"><button class="btn primary" id="addp">＋ 選手を追加</button><button class="btn" id="bulkp">まとめて追加</button></div>';
    html += '<button class="btn block" id="importr" style="margin-top:8px">過去のBIG3記録を取り込む</button>';
    html += '<div class="tiny muted" style="margin:6px 0">選手は削除できません。退部・引退・卒業は在籍状況を変更してください（過去の記録は残ります）。</div><div class="list">';
    B.players.forEach(function (p) {
      html += '<a class="item" href="javascript:void(0)" data-pid="' + esc(p.id) + '"><span><b>' + esc(p.name) + '</b> <span class="small muted">' + esc([p.id, gradeLabel(p.grade), p.position, p.status].filter(Boolean).join('・')) + '</span></span><span>編集</span></a>';
    });
    html += '</div>';
    body.innerHTML = html;
    document.getElementById('addp').addEventListener('click', function () { playerForm(null); });
    document.getElementById('bulkp').addEventListener('click', bulkPlayerForm);
    document.getElementById('importr').addEventListener('click', importRecordsForm);
    body.querySelectorAll('[data-pid]').forEach(function (a) {
      a.addEventListener('click', function () { playerForm(playerById(a.getAttribute('data-pid'))); });
    });
  }

  function selectHtml(id, options, value, allowEmpty) {
    return '<select id="' + id + '">' + (allowEmpty ? '<option value="">（なし）</option>' : '') + options.map(function (o) {
      return '<option' + (o === value ? ' selected' : '') + '>' + esc(o) + '</option>';
    }).join('') + '</select>';
  }

  function playerForm(p) {
    var isNew = !p;
    p = p || { name: '', kana: '', entryYear: B.home.fiscalYear, status: '在籍', position: '', subPosition: '', batting: '右投右打', weightGoal: '維持', targetWeight: null, note: '' };
    modal('<h2 style="margin-top:0">' + (isNew ? '選手を追加' : '選手を編集（' + esc(p.id) + '）') + '</h2>' +
      '<label class="field"><span>氏名</span><input type="text" id="fn" value="' + esc(p.name) + '"></label>' +
      '<label class="field"><span>ふりがな</span><input type="text" id="fk" value="' + esc(p.kana || '') + '"></label>' +
      '<div class="grid2"><label class="field"><span>入学年度</span><input type="text" inputmode="numeric" id="fy" value="' + esc(p.entryYear) + '"></label>' +
      '<label class="field"><span>在籍状況</span>' + selectHtml('fs', B.choices.status, p.status) + '</label></div>' +
      '<div class="grid2"><label class="field"><span>ポジション</span>' + selectHtml('fp', B.choices.position, p.position, true) + '</label>' +
      '<label class="field"><span>投打</span>' + selectHtml('fb', B.choices.batting, p.batting, true) + '</label></div>' +
      '<label class="field"><span>サブポジション（カンマ区切り）</span><input type="text" id="fsp" value="' + esc(p.subPosition || '') + '"></label>' +
      '<div class="grid2"><label class="field"><span>体重目標</span>' + selectHtml('fw', B.choices.weightGoal, p.weightGoal, true) + '</label>' +
      '<label class="field"><span>目標体重kg（任意）</span><input type="text" inputmode="decimal" id="ftw" value="' + esc(p.targetWeight === null ? '' : p.targetWeight) + '"></label></div>' +
      '<label class="field"><span>備考（怪我・配慮事項など）</span><input type="text" id="fnote" value="' + esc(p.note || '') + '"></label>' +
      '<div class="grid2"><button class="btn" id="fc">閉じる</button><button class="btn primary" id="fsv">保存</button></div>',
    function (m, close) {
      m.querySelector('#fc').addEventListener('click', close);
      m.querySelector('#fsv').addEventListener('click', function () {
        var btn = this;
        btn.disabled = true;
        var input = {
          '氏名': m.querySelector('#fn').value, 'ふりがな': m.querySelector('#fk').value, '入学年度': m.querySelector('#fy').value,
          '在籍状況': m.querySelector('#fs').value, 'ポジション': m.querySelector('#fp').value, '投打': m.querySelector('#fb').value,
          'サブポジション': m.querySelector('#fsp').value, '体重目標': m.querySelector('#fw').value,
          '目標体重kg': m.querySelector('#ftw').value, '備考': m.querySelector('#fnote').value
        };
        if (!isNew) input['選手ID'] = p.id;
        api('api_savePlayer', input).then(function () { return reloadBoot(); }).then(function () {
          close(); toast('保存しました'); routes.admin('players');
        }).catch(function (e) { btn.disabled = false; toast(errText(e), 'err'); });
      });
    });
  }

  // 「2年 山田太郎（やまだたろう）」のような行を読み取る
  function parsePlayerLines(text, fy) {
    var names = {};
    B.players.forEach(function (p) { names[String(p.name).replace(/\s/g, '')] = true; });
    return String(text || '').split(/\r?\n/).map(function (line) {
      var raw = line.trim();
      if (!raw) return null;
      var t = raw.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
      var m = t.match(/^([1-3])\s*年(?:生)?[\s　,、]*(.+)$/);
      if (!m) return { raw: raw, error: '学年が読み取れません（例：2年 山田太郎）' };
      var rest = m[2].trim(), kana = '';
      var k = rest.match(/^(.+?)[\s　]*[（(]\s*([^）)]*?)\s*[）)]?\s*$/);
      if (k) { rest = k[1].trim(); kana = k[2].trim(); }
      if (!rest) return { raw: raw, error: '名前がありません' };
      var grade = Number(m[1]);
      var r = { raw: raw, name: rest, kana: kana, grade: grade, entryYear: fy - grade + 1 };
      var key = rest.replace(/[\s　]/g, '');
      if (names[key]) r.error = '同じ名前の選手が登録済みです';
      names[key] = true;
      return r;
    }).filter(Boolean);
  }

  function bulkPlayerForm() {
    var fy = B.home.fiscalYear;
    modal('<h2 style="margin-top:0">選手をまとめて追加</h2>' +
      '<div class="small">1人1行で「学年 名前（ふりがな）」を貼り付けてください。ふりがなは省略できます。ポジションなどはあとから各選手の「編集」で入れられます。</div>' +
      '<textarea id="bt" rows="10" style="width:100%;margin-top:8px" placeholder="2年 山田太郎（やまだたろう）&#10;1年 佐藤次郎（さとうじろう）"></textarea>' +
      '<div id="bprev" class="small" style="margin-top:8px"></div>' +
      '<div class="grid2" style="margin-top:10px"><button class="btn" id="bc">閉じる</button><button class="btn primary" id="bsv" disabled>登録する</button></div>',
    function (m, close) {
      var list = [];
      var ta = m.querySelector('#bt'), prev = m.querySelector('#bprev'), sv = m.querySelector('#bsv');
      function upd() {
        list = parsePlayerLines(ta.value, fy);
        var ok = list.filter(function (r) { return !r.error; });
        prev.innerHTML = list.length ? '<b>' + ok.length + '人を登録します</b>' + (ok.length < list.length ? '（' + (list.length - ok.length) + '行は登録しません）' : '') +
          '<table class="admin" style="margin-top:6px"><tbody>' + list.map(function (r) {
            return r.error ? '<tr><td colspan="3" style="color:#b42318">✕ ' + esc(r.raw) + '<br><span class="tiny">' + esc(r.error) + '</span></td></tr>'
              : '<tr><td>' + r.grade + '年</td><td>' + esc(r.name) + '<div class="tiny muted">' + esc(r.kana) + '</div></td><td class="tiny muted">' + r.entryYear + '年度入学</td></tr>';
          }).join('') + '</tbody></table>' : '';
        sv.disabled = !ok.length;
      }
      ta.addEventListener('input', upd);
      m.querySelector('#bc').addEventListener('click', close);
      sv.addEventListener('click', function () {
        var ok = list.filter(function (r) { return !r.error; });
        sv.disabled = true; ta.disabled = true;
        var done = 0;
        var chain = Promise.resolve();
        ok.forEach(function (r) {
          chain = chain.then(function () {
            sv.textContent = '登録中… ' + done + '/' + ok.length;
            return api('api_savePlayer', { '氏名': r.name, 'ふりがな': r.kana, '入学年度': r.entryYear, '在籍状況': '在籍', '体重目標': '維持' });
          }).then(function () { done++; });
        });
        chain.then(function () { return reloadBoot(); }).then(function () {
          close(); toast(done + '人を登録しました'); routes.admin('players');
        }).catch(function (e) {
          toast(done + '人まで登録しました。' + errText(e), 'err');
          reloadBoot().then(function () { close(); routes.admin('players'); });
        });
      });
    });
  }

  // 「2025-11-20 岩崎 ベンチ50 スクワット90 デッド110」のような行を読み取る（重量はすべて実測の1RM）
  var IMPORT_ITEMS = [['bench', /^ベンチ(?:プレス)?/], ['squat', /^スクワット/], ['deadlift', /^デッド(?:リフト)?/]];
  function findPlayerByName(name) {
    var key = String(name).replace(/[\s　]/g, '');
    var exact = B.players.filter(function (p) { return String(p.name).replace(/[\s　]/g, '') === key; });
    if (exact.length === 1) return exact[0];
    var pre = B.players.filter(function (p) { return String(p.name).replace(/[\s　]/g, '').indexOf(key) === 0; });
    return pre.length === 1 ? pre[0] : null;
  }
  function parseRecordLines(text) {
    return String(text || '').split(/\r?\n/).map(function (line) {
      var raw = line.trim();
      if (!raw) return null;
      var t = raw.replace(/[０-９．，]/g, function (c) { return c === '．' || c === '，' ? '.' : String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
        .replace(/(\d),(\d)/g, '$1.$2');
      var m = t.match(/^(\d{4})[-\/年](\d{1,2})[-\/月](\d{1,2})日?[\s　]+(\S+)[\s　]+(.+)$/);
      if (!m) return { raw: raw, error: '「日付 名字 種目と重量」の形になっていません' };
      var date = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
      var player = findPlayerByName(m[4]);
      if (!player) return { raw: raw, error: '選手「' + m[4] + '」が見つかりません' };
      var vals = {}, bad = '';
      m[5].split(/[\s　]+/).forEach(function (tok) {
        if (!tok) return;
        var hit = IMPORT_ITEMS.filter(function (x) { return x[1].test(tok); })[0];
        var w = hit ? Number(tok.replace(hit[1], '').replace(/kg$/i, '')) : NaN;
        if (!hit || !(w > 0)) bad = tok; else vals[hit[0]] = w;
      });
      if (bad) return { raw: raw, error: '「' + bad + '」が読み取れません（例：ベンチ50）' };
      if (!Object.keys(vals).length) return { raw: raw, error: '記録がありません' };
      if (date > B.today) return { raw: raw, error: '未来の日付です' };
      return { raw: raw, date: date, player: player, vals: vals };
    }).filter(Boolean);
  }

  function importRecordsForm() {
    modal('<h2 style="margin-top:0">過去のBIG3記録を取り込む</h2>' +
      '<div class="small">1行に「日付 名字 種目と重量」を書いて貼り付けてください。重量は<b>実測の1RM</b>として登録します。測定日はなければ自動で作ります。同じ日・同じ選手の記録がすでにあれば上書きします。</div>' +
      '<textarea id="it" rows="10" style="width:100%;margin-top:8px" placeholder="2025-11-20 岩崎 ベンチ50 スクワット90 デッド110"></textarea>' +
      '<div id="iprev" class="small" style="margin-top:8px"></div>' +
      '<div class="grid2" style="margin-top:10px"><button class="btn" id="ic">閉じる</button><button class="btn primary" id="isv" disabled>取り込む</button></div>',
    function (m, close) {
      var list = [];
      var ta = m.querySelector('#it'), prev = m.querySelector('#iprev'), sv = m.querySelector('#isv');
      function upd() {
        list = parseRecordLines(ta.value);
        var ok = list.filter(function (r) { return !r.error; });
        var n = 0; ok.forEach(function (r) { n += Object.keys(r.vals).length; });
        var dates = {}; ok.forEach(function (r) { dates[r.date] = 1; });
        prev.innerHTML = list.length ? '<b>' + Object.keys(dates).length + '日分・' + n + '件を取り込みます</b>' + (ok.length < list.length ? '（' + (list.length - ok.length) + '行は取り込みません）' : '') +
          '<table class="admin" style="margin-top:6px"><tbody>' + list.map(function (r) {
            return r.error ? '<tr><td colspan="3" style="color:#b42318">✕ ' + esc(r.raw) + '<br><span class="tiny">' + esc(r.error) + '</span></td></tr>'
              : '<tr><td class="tiny">' + esc(r.date) + '</td><td>' + esc(r.player.name) + '</td><td class="tiny">' +
                IMPORT_ITEMS.filter(function (x) { return r.vals[x[0]] !== undefined; }).map(function (x) {
                  return ({ bench: 'ベ', squat: 'ス', deadlift: 'デ' })[x[0]] + r.vals[x[0]];
                }).join(' ') + '</td></tr>';
          }).join('') + '</tbody></table>' : '';
        sv.disabled = !ok.length;
      }
      ta.addEventListener('input', upd);
      m.querySelector('#ic').addEventListener('click', close);
      sv.addEventListener('click', function () {
        var byDate = {};
        list.filter(function (r) { return !r.error; }).forEach(function (r) { (byDate[r.date] = byDate[r.date] || []).push(r); });
        var dates = Object.keys(byDate).sort();
        sv.disabled = true; ta.disabled = true;
        var done = 0, count = 0;
        var chain = Promise.resolve();
        dates.forEach(function (d) {
          chain = chain.then(function () {
            sv.textContent = '取り込み中… ' + done + '/' + dates.length + '日';
            var sid = 'S' + d.replace(/-/g, '');
            var has = B.sessions.some(function (s) { return s.id === sid; });
            var mo = Number(d.slice(5, 7));
            return has ? null : api('api_createSession', { date: d, type: 'その他', mode: (mo >= 11 || mo <= 3) ? '冬季' : 'シーズン', height: false, conditions: '過去の記録表から取り込み' });
          }).then(function () {
            var entries = [];
            byDate[d].forEach(function (r) {
              Object.keys(r.vals).forEach(function (code) {
                entries.push({ playerId: r.player.id, itemCode: code, weight: String(r.vals[code]), reps: '1', valueType: '実測' });
              });
            });
            count += entries.length;
            return api('api_saveRecords', 'S' + d.replace(/-/g, ''), entries);
          }).then(function () { done++; });
        });
        chain.then(function () { return reloadBoot(); }).then(function () {
          close(); toast(done + '日分・' + count + '件を取り込みました');
        }).catch(function (e) {
          toast(done + '日分まで取り込みました。' + errText(e), 'err');
          reloadBoot().then(close);
        });
      });
    });
  }

  function appUrl() { return location.origin + location.pathname; }

  function showLoginCode(login, name) {
    var text = '野球部 フィジカル測定アプリ\n' + appUrl() + '\nメールアドレス：' + login.email + '\n登録コード：' + login.code + '\n（' + login.expires + ' まで有効・1回限り）';
    modal('<h2 style="margin-top:0">登録コード</h2><div class="small">' + esc(name || login.email) + ' さんに、次の内容を伝えてください。アプリを開いてメールアドレスと登録コードを入力するとログインできます。</div>' +
      '<div class="card" style="margin-top:10px;text-align:center"><div class="tiny muted">登録コード</div><div style="font-size:32px;font-weight:700;letter-spacing:4px">' + esc(login.code) + '</div>' +
      '<div class="tiny muted">' + esc(login.email) + '・' + esc(login.expires) + ' まで有効・1回限り</div>' +
      (login.kind ? '<div class="small" style="margin-top:4px"><b>' + esc(login.kind === '入力専用' ? '個人のスマホ用（入力専用）' : '部の iPad 用（閲覧可）') + '</b></div>' : '') + '</div>' +
      '<div class="tiny muted" style="word-break:break-all">アプリのURL：' + esc(appUrl()) + '</div>' +
      '<div class="grid2" style="margin-top:10px"><button class="btn" id="lcclose">閉じる</button><button class="btn primary" id="lcshare">送る・コピー</button></div>',
    function (m, close) {
      m.querySelector('#lcclose').addEventListener('click', close);
      m.querySelector('#lcshare').addEventListener('click', function () {
        if (navigator.share) { navigator.share({ text: text }).catch(function () {}); return; }
        if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast('コピーしました'); });
      });
    });
  }

  function adminCoaches(body) {
    var html = '<div class="tiny muted">アプリを使えるのは、ここに登録され「有効」になっているコーチだけです。登録すると<b>登録コード</b>が表示されるので本人に伝えてください。機種変更やコードの期限切れのときは「コード発行」で出し直します。端末をなくしたときは「全端末ログアウト」を押してください。</div>' +
      '<div class="notice small" style="margin-top:8px">登録コードは端末ごとに種類を選びます。<br><b>入力専用</b>（個人のスマホ）：測定の入力だけ。一覧・グラフ・過去の記録は見られず、データは端末に残りません。<br><b>閲覧可</b>（部の iPad）：すべての画面が使えます。</div>';
    html += '<div class="list" style="margin-top:8px">';
    B.coaches.forEach(function (c) {
      html += '<div class="card"><div style="display:flex;justify-content:space-between;gap:8px"><b>' + esc(c.name) + '</b><span class="small">' + esc(c.role) + '・' + (c.enabled ? '有効' : '無効') + '</span></div>' +
        '<div class="tiny muted">' + esc(c.email) + '</div>' +
        '<div class="tiny">ログイン中の端末 ' + c.devices + '台' + (c.inputDevices ? '（うち入力専用 ' + c.inputDevices + '台）' : '') +
        (c.codePending ? '・' + esc(c.codeKind || '') + 'の登録コード発行済み（' + esc(c.codeExpires.slice(0, 16)) + ' まで）' : '') + '</div>' +
        '<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap"><button class="btn small" data-ce="' + esc(c.email) + '">編集</button>' +
        (c.enabled ? '<button class="btn small" data-code="' + esc(c.email) + '">コード発行</button>' : '') +
        (c.devices ? '<button class="btn small" data-revoke="' + esc(c.email) + '">全端末ログアウト</button>' : '') + '</div></div>';
    });
    html += '</div><h3>コーチを追加・変更</h3><div class="card">' +
      '<label class="field"><span>メールアドレス（本人の確認と記録に使います）</span><input type="email" id="ce" autocomplete="off"></label>' +
      '<label class="field"><span>氏名（入力者名として記録に残ります）</span><input type="text" id="cn"></label>' +
      '<label class="field"><span>権限</span>' + selectHtml('cr', B.choices.role, '入力者') + '</label>' +
      '<label class="field"><span>新しく登録するときの登録コード</span><select id="ck"><option value="入力専用">個人のスマホ（入力専用）</option><option value="閲覧可">部の iPad（閲覧可）</option></select></label>' +
      '<label class="check"><input type="checkbox" id="cen" checked> 有効（外すと全端末からログアウトします）</label>' +
      '<button class="btn primary block" id="csv">保存</button></div>';
    body.innerHTML = html;
    function coach(email) { return B.coaches.filter(function (x) { return x.email === email; })[0]; }
    body.querySelectorAll('[data-ce]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = coach(b.getAttribute('data-ce'));
        document.getElementById('ce').value = c.email;
        document.getElementById('cn').value = c.name;
        document.getElementById('cr').value = c.role;
        document.getElementById('cen').checked = c.enabled;
        document.getElementById('ce').scrollIntoView({ behavior: 'smooth' });
      });
    });
    body.querySelectorAll('[data-code]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = coach(b.getAttribute('data-code'));
        modal('<h2 style="margin-top:0">登録コードを発行</h2><div class="small">' + esc(c.name) + ' さんが使う端末を選んでください。' +
          (c.codePending ? '<br>発行済みのコードは使えなくなります。' : '') + '</div>' +
          '<button class="btn primary block" style="margin-top:12px" data-kind="入力専用">個人のスマホ（入力専用）</button>' +
          '<button class="btn block" style="margin-top:8px" data-kind="閲覧可">部の iPad（閲覧可）</button>' +
          '<button class="btn block" style="margin-top:8px" id="kc">やめる</button>',
        function (m, close) {
          m.querySelector('#kc').addEventListener('click', close);
          m.querySelectorAll('[data-kind]').forEach(function (kb) {
            kb.addEventListener('click', function () {
              close();
              api('api_issueLoginCode', c.email, kb.getAttribute('data-kind')).then(function (login) {
                showLoginCode(login, c.name);
                return reloadBoot();
              }).then(function () { routes.admin('coaches'); }).catch(function (e) { toast(errText(e), 'err'); });
            });
          });
        });
      });
    });
    body.querySelectorAll('[data-revoke]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = coach(b.getAttribute('data-revoke'));
        if (!confirm(c.name + ' さんの全端末をログアウトさせますか？（もう一度使うには新しい登録コードが必要です）')) return;
        api('api_revokeDevices', c.email).then(function (r) {
          toast(r.revoked + '台をログアウトさせました');
          return reloadBoot();
        }).then(function () { routes.admin('coaches'); }).catch(function (e) { toast(errText(e), 'err'); });
      });
    });
    document.getElementById('csv').addEventListener('click', function () {
      var name = document.getElementById('cn').value;
      api('api_saveCoach', { email: document.getElementById('ce').value, name: name,
        role: document.getElementById('cr').value, enabled: document.getElementById('cen').checked, codeKind: document.getElementById('ck').value })
        .then(function (r) {
          return reloadBoot().then(function () {
            routes.admin('coaches');
            if (r && r.login) showLoginCode(r.login, name); else toast('保存しました');
          });
        })
        .catch(function (e) { toast(errText(e), 'err'); });
    });
  }

  function adminSettings(body) {
    var desc = {};
    var html = '<div class="tiny muted">設定の変更は以後の計算から反映されます。保存済みの推定1RM・目標は変わりません。推定式（formula）の切り替えは年度の区切りでのみ行ってください。</div>';
    html += '<table class="admin"><thead><tr><th>設定</th><th>値</th><th></th></tr></thead><tbody>';
    Object.keys(B.settings).forEach(function (k) {
      html += '<tr><td><b>' + esc(k) + '</b></td><td><input type="text" data-sk="' + esc(k) + '" value="' + esc(B.settings[k]) + '"></td>' +
        '<td><button class="btn small" data-ss="' + esc(k) + '">保存</button></td></tr>';
    });
    html += '</tbody></table>';
    html += '<h3>練習サイクル</h3><div class="tiny muted">割合は 0.65 または 65 で入力。行を足す・消すと練習の回数を変えられます（例：冬季に週3回）。</div>';
    html += '<table class="admin" id="cyc"><thead><tr><th>モード</th><th>回目</th><th>割合</th><th>回数</th><th>セット</th><th></th></tr></thead><tbody>';
    B.cycles.forEach(function (c) { html += cycleRow(c); });
    html += '</tbody></table><div class="grid2" style="margin-top:8px"><button class="btn" id="cadd">＋ 行を追加</button><button class="btn primary" id="csave">練習サイクルを保存</button></div>';
    body.innerHTML = html;
    void desc;
    body.querySelectorAll('[data-ss]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.getAttribute('data-ss');
        var v = body.querySelector('[data-sk="' + k + '"]').value;
        if (k === 'formula' && v !== B.settings.formula && !confirm('推定式を変えると、過去の記録と比較できなくなります。年度の区切りですか？')) return;
        api('api_saveSetting', k, v).then(function () { return reloadBoot(); })
          .then(function () { toast(k + ' を保存しました'); })
          .catch(function (e) { toast(errText(e), 'err'); });
      });
    });
    document.getElementById('cadd').addEventListener('click', function () {
      var tb = document.querySelector('#cyc tbody');
      var tmp = document.createElement('tbody');
      tmp.innerHTML = cycleRow({ mode: '冬季', n: tb.children.length + 1, pct: 0.7, reps: 8, sets: 3 });
      tb.appendChild(tmp.firstChild);
    });
    body.addEventListener('click', function (ev) {
      if (ev.target.getAttribute('data-cdel') !== null) ev.target.closest('tr').remove();
    });
    document.getElementById('csave').addEventListener('click', function () {
      var list = [];
      document.querySelectorAll('#cyc tbody tr').forEach(function (tr) {
        var f = tr.querySelectorAll('input,select');
        list.push({ mode: f[0].value, n: f[1].value, pct: f[2].value, reps: f[3].value, sets: f[4].value });
      });
      api('api_saveCycles', list).then(function () { return reloadBoot(); })
        .then(function () { toast('練習サイクルを保存しました'); routes.admin('settings'); })
        .catch(function (e) { toast(errText(e), 'err'); });
    });
  }
  function cycleRow(c) {
    return '<tr><td><select>' + B.choices.mode.map(function (m) { return '<option' + (m === c.mode ? ' selected' : '') + '>' + esc(m) + '</option>'; }).join('') + '</select></td>' +
      '<td><input type="text" inputmode="numeric" value="' + esc(c.n) + '"></td><td><input type="text" inputmode="decimal" value="' + esc(c.pct) + '"></td>' +
      '<td><input type="text" inputmode="numeric" value="' + esc(c.reps) + '"></td><td><input type="text" inputmode="numeric" value="' + esc(c.sets) + '"></td>' +
      '<td><button class="btn small" data-cdel>削除</button></td></tr>';
  }

  function adminItems(body) {
    var html = '<div class="tiny muted">新しい測定項目（例：30m走）は、スプレッドシートの「測定項目」シートに行を足すと入力画面と選手詳細に出ます。無効にすると画面から消えます（データは残ります）。備考には標準フォーム条件を書くと入力画面に表示されます。</div>';
    html += '<table class="admin"><thead><tr><th>項目</th><th>下限</th><th>上限</th><th>有効</th><th></th></tr></thead><tbody>';
    B.items.forEach(function (it) {
      html += '<tr><td><b>' + esc(it.name) + '</b><br><span class="tiny muted">' + esc(it.code) + '・' + esc(it.unit) + '・' + esc(it.inputType) + '</span>' +
        '<input type="text" data-in="' + esc(it.code) + '" value="' + esc(it.note) + '" placeholder="備考（標準フォームなど）"></td>' +
        '<td><input type="text" inputmode="decimal" data-lo="' + esc(it.code) + '" value="' + esc(it.lower === null ? '' : it.lower) + '"></td>' +
        '<td><input type="text" inputmode="decimal" data-hi="' + esc(it.code) + '" value="' + esc(it.upper === null ? '' : it.upper) + '"></td>' +
        '<td><input type="checkbox" data-en="' + esc(it.code) + '"' + (it.enabled ? ' checked' : '') + '></td>' +
        '<td><button class="btn small" data-is="' + esc(it.code) + '">保存</button></td></tr>';
    });
    html += '</tbody></table>';
    body.innerHTML = html;
    body.querySelectorAll('[data-is]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = b.getAttribute('data-is');
        api('api_saveItem', c, { lower: body.querySelector('[data-lo="' + c + '"]').value, upper: body.querySelector('[data-hi="' + c + '"]').value,
          enabled: body.querySelector('[data-en="' + c + '"]').checked, note: body.querySelector('[data-in="' + c + '"]').value })
          .then(function () { return reloadBoot(); })
          .then(function () { toast('保存しました'); })
          .catch(function (e) { toast(errText(e), 'err'); });
      });
    });
  }

  function adminHistory(body) {
    body.innerHTML = '<div class="loading">読み込み中…</div>';
    api('api_getHistory', 50).then(function (list) {
      var html = '<table class="admin"><thead><tr><th>日時・操作者</th><th>対象</th><th>変更前 → 変更後</th></tr></thead><tbody>';
      list.forEach(function (h) {
        html += '<tr><td>' + esc(h.at) + '<br><span class="tiny muted">' + esc(h.by) + '</span></td><td>' + esc(h.sheet) + '<br><span class="tiny muted">' + esc(h.col) + '</span></td>' +
          '<td>' + esc(h.before) + ' → ' + esc(h.after) + '</td></tr>';
      });
      if (!list.length) html += '<tr><td colspan="3" class="muted">履歴はまだありません</td></tr>';
      body.innerHTML = html + '</tbody></table>';
    }).catch(function (e) { body.innerHTML = '<div class="warn">' + esc(errText(e)) + '</div>'; });
  }

  // ====================================================================
  // ログイン
  // ====================================================================
  function deviceName() {
    var ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return 'Android';
    if (/Mac/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows';
    return 'ブラウザ';
  }

  function showLogin(message) {
    leaveGuard = null;
    destroyCharts();
    setTitle('ログイン');
    document.getElementById('who').textContent = '';
    var last = load('mp:lastEmail') || '';
    var html = '<h1>ログイン</h1>';
    if (message) html += '<div class="warn">' + esc(message) + '</div>';
    if (!API_URL) html += '<div class="warn">API の URL が設定されていません。管理者は config.js を確認してください。</div>';
    html += '<div class="card"><div class="small muted" style="margin-bottom:8px">管理者から受け取ったメールアドレスと登録コードを入力してください。1台につき1回だけ必要です。</div>' +
      '<label class="field"><span>メールアドレス</span><input type="email" id="lemail" autocomplete="username" value="' + esc(last) + '"></label>' +
      '<label class="field"><span>登録コード（8文字）</span><input type="text" id="lcode" autocomplete="one-time-code" autocapitalize="characters" placeholder="ABCD-EFGH" style="letter-spacing:2px;text-transform:uppercase"></label>' +
      '<button class="btn primary block" id="lgo">ログイン</button></div>' +
      '<div class="notice">ホーム画面に追加すると、アプリのように使えます。<br>iPhone：Safari の共有ボタン →「ホーム画面に追加」<br>Android：Chrome のメニュー →「アプリをインストール」または「ホーム画面に追加」</div>';
    app.innerHTML = html;
    document.getElementById('lgo').addEventListener('click', function () {
      var btn = this;
      var email = document.getElementById('lemail').value.trim();
      var code = document.getElementById('lcode').value.trim();
      if (!email || !code) { toast('メールアドレスと登録コードを入力してください', 'err'); return; }
      btn.disabled = true;
      btn.textContent = 'ログイン中…';
      rawCall('login', [email, code, deviceName()], '').then(function (r) {
        clearReadCache();
        store(AUTH_KEY, { token: r.token, email: r.email, name: r.name, inputOnly: !!r.inputOnly });
        store('mp:lastEmail', r.email);
        toast(r.name + ' さん、ログインしました');
        start();
      }).catch(function (e) {
        btn.disabled = false;
        btn.textContent = 'ログイン';
        toast(errText(e), 'err');
      });
    });
  }

  function authLost(message) {
    var a = getAuth();
    try { localStorage.removeItem(AUTH_KEY); } catch (e) {}
    clearReadCache();
    if (a) showLogin(message || 'もう一度ログインしてください');
  }

  routes.logout = function () {
    var n = outbox().length;
    if (n && !confirm('送信待ちの入力が' + n + '件あります。ログアウトしても端末には残りますが、送信は次にログインしたときになります。ログアウトしますか？')) {
      go('home');
      return;
    }
    if (!n && !confirm('この端末をログアウトしますか？（もう一度使うには新しい登録コードが必要です）')) { go('home'); return; }
    var a = getAuth();
    rawCall('logout', [], a && a.token).catch(function () {});
    try { localStorage.removeItem(AUTH_KEY); } catch (e) {}
    clearReadCache();
    history.replaceState(null, '', location.pathname + location.search);
    showLogin('ログアウトしました');
  };

  // ====================================================================
  // 起動
  // ====================================================================
  function start() {
    if (!getAuth()) { showLogin(); return; }
    loading();
    reloadBoot().then(function () {
      var a = getAuth();
      if (a && !!a.inputOnly !== !!B.user.inputOnly) {
        clearReadCache();
        a.inputOnly = !!B.user.inputOnly;
        store(AUTH_KEY, a);
      }
      document.getElementById('who').innerHTML = esc(B.user.name) + '（' + (B.user.inputOnly ? '入力専用' : esc(B.user.role)) + '）';
      route();
      flushOutbox();
    }).catch(function (e) {
      if (e.code === 'AUTH') return;
      app.innerHTML = '<div class="warn">' + esc(errText(e)) + '</div><button class="btn primary block" onclick="location.reload()">もう一度読み込む</button>';
    });
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !/[?&]nosw/.test(location.search)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }
  updateNetBar();
  start();
})();
