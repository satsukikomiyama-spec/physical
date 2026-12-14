/**
 * ローカル検証用の Google Apps Script サービスの簡易モック。
 * src/*.js を vm で読み込み、スプレッドシートをメモリ上で再現する。本番には含めない。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function pad(n) { return String(n).padStart(2, '0'); }

class MockRange {
  constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nr; r++) {
      const line = [];
      for (let c = 0; c < this.nc; c++) {
        const v = (this.sheet.data[this.row - 1 + r] || [])[this.col - 1 + c];
        line.push(v === undefined ? '' : v);
      }
      out.push(line);
    }
    return out;
  }
  setValues(values) {
    if (values.length !== this.nr || values[0].length !== this.nc) throw new Error('範囲のサイズが一致しません');
    values.forEach((line, r) => {
      const idx = this.row - 1 + r;
      while (this.sheet.data.length <= idx) this.sheet.data.push([]);
      line.forEach((v, c) => { this.sheet.data[idx][this.col - 1 + c] = v; });
    });
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  clearContent() {
    for (let r = 0; r < this.nr; r++) {
      const line = this.sheet.data[this.row - 1 + r];
      if (!line) continue;
      for (let c = 0; c < this.nc; c++) line[this.col - 1 + c] = '';
    }
    return this;
  }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

class MockSheet {
  constructor(name) { this.name = name; this.data = []; }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) {
      if ((this.data[i] || []).some((v) => v !== '' && v !== undefined && v !== null)) return i + 1;
    }
    return 0;
  }
  getLastColumn() { return this.data.reduce((m, l) => Math.max(m, (l || []).length), 0); }
  getMaxRows() { return Math.max(1000, this.data.length); }
  getRange(row, col, nr, nc) { return new MockRange(this, row, col, nr || 1, nc || 1); }
  getDataRange() { return new MockRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  setFrozenRows() { return this; }
  deleteRow(row) { this.data.splice(row - 1, 1); return this; }
}

class MockSpreadsheet {
  constructor(id) { this.id = id; this.sheets = [new MockSheet('シート1')]; }
  getId() { return this.id; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n) { const s = new MockSheet(n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets.slice(); }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  setSpreadsheetTimeZone() {}
}

function createGas(opts = {}) {
  const state = {
    user: opts.user || 'admin@example.com',
    props: {},
    spreadsheets: {},
    locked: false,
    logs: []
  };
  const formatDate = (d, tz, fmt) => {
    // Asia/Tokyo 固定（UTC+9）
    const t = new Date(d.getTime() + 9 * 3600 * 1000);
    return fmt.replace('yyyy', t.getUTCFullYear()).replace('MM', pad(t.getUTCMonth() + 1)).replace('dd', pad(t.getUTCDate()))
      .replace('HH', pad(t.getUTCHours())).replace('mm', pad(t.getUTCMinutes())).replace('ss', pad(t.getUTCSeconds()));
  };
  const globals = {
    console,
    SpreadsheetApp: {
      openById(id) { const s = state.spreadsheets[id]; if (!s) throw new Error('not found ' + id); return s; },
      getActiveSpreadsheet() { return null; },
      create() { const id = 'mock-' + crypto.randomUUID().slice(0, 8); state.spreadsheets[id] = new MockSpreadsheet(id); return state.spreadsheets[id]; },
      flush() {}
    },
    PropertiesService: {
      getScriptProperties() {
        return { getProperty: (k) => (k in state.props ? state.props[k] : null), setProperty: (k, v) => { state.props[k] = String(v); } };
      }
    },
    Session: {
      getActiveUser() { return { getEmail: () => state.user }; },
      getScriptTimeZone() { return 'Asia/Tokyo'; }
    },
    Utilities: {
      formatDate, getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => Array.from(crypto.createHash(alg).update(String(text), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b))
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(text) { return { text, getContent() { return this.text; }, setMimeType() { return this; } }; }
    },
    LockService: {
      getScriptLock() {
        return {
          tryLock() { if (state.locked) return false; state.locked = true; return true; },
          releaseLock() { state.locked = false; }
        };
      }
    },
    Logger: { log: (m) => state.logs.push(m) },
    HtmlService: {}
  };
  const context = vm.createContext(globals);
  const srcDir = path.join(__dirname, '..', 'src');
  // GAS と同じく、全ファイルを1つのグローバル空間で順に実行する
  if (opts.bundle) {
    // 配布用の1ファイル（コード.gs）をそのまま読み込む
    vm.runInContext(fs.readFileSync(opts.bundle, 'utf8'), context, { filename: path.basename(opts.bundle) });
  } else {
    const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();
    for (const f of files) {
      vm.runInContext(fs.readFileSync(path.join(srcDir, f), 'utf8'), context, { filename: f });
    }
  }
  return {
    context,
    state,
    as(email) { state.user = email; return this; },
    /** 1リクエスト分の実行：GAS と同じく毎回キャッシュを捨てる */
    call(fn, ...args) {
      vm.runInContext('DB_CACHE_ = {}; SS_ = null;', context);
      const r = context[fn](...args);
      // google.script.run と同じく JSON で受け渡す
      return r === undefined ? null : JSON.parse(JSON.stringify(r));
    },
    /** アプリと同じく doPost に JSON を送る */
    post(body) {
      vm.runInContext('DB_CACHE_ = {}; SS_ = null;', context);
      const out = context.doPost({ postData: { contents: JSON.stringify(body) } });
      return JSON.parse(out.getContent());
    },
    /** 登録コードを発行してログインし、端末トークンを返す */
    loginAs(email, kind) {
      const prev = state.user;
      const code = this.call('issueLoginCode_', email, 'test', kind).code;
      state.user = prev;
      const r = this.post({ fn: 'login', args: [email, code, 'test'] });
      if (!r.ok) throw new Error(r.error);
      return r.result.token;
    },
    spreadsheet() { return state.spreadsheets[state.props.SPREADSHEET_ID]; },
    sheetRows(name) {
      const sh = this.spreadsheet().getSheetByName(name);
      const [head, ...rest] = sh.data;
      return rest.filter((l) => l.some((v) => v !== '')).map((l) => Object.fromEntries(head.map((h, i) => [h, l[i] === undefined ? '' : l[i]])));
    },
    srcDir
  };
}

module.exports = { createGas };
