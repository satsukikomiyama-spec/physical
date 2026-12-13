/**
 * ローカル確認用サーバー。web/（アプリ）を配信し、/exec で GAS の doPost をモック上で動かす。
 *   npm run dev → http://localhost:8080/
 * 起動時に表示される登録コードでログインする。データはメモリ上のみ（再起動で初期化）。
 * /dev/code?email=… で登録コードを発行し直せる（ローカル確認専用）。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createGas } = require('./gas-mock.js');

const WEB = path.join(__dirname, '..', 'web');
const g = createGas({ user: 'admin@example.com' });
const codes = seed(g);

function seed(g) {
  g.call('setup');
  const coach = g.call('api_saveCoach', { email: 'coach@example.com', name: '佐藤コーチ', role: '入力者' });
  g.call('seedDemoPlayers');
  g.call('api_createSession', { date: '2026-11-21', type: '冬季前', mode: '冬季', conditions: 'トレーニング室・練習前' });
  g.call('api_createSession', { date: '2026-12-05', type: '定期', mode: '冬季', conditions: 'トレーニング室・練習前' });
  g.call('api_createSession', { date: '2026-12-19', type: '定期', mode: '冬季', conditions: 'トレーニング室・練習前' });
  const players = g.call('api_bootstrap').players;
  const sessions = ['S20261121', 'S20261205', 'S20261219'];
  let seedN = 7;
  const rnd = () => { seedN = (seedN * 9301 + 49297) % 233280; return seedN / 233280; };
  players.forEach((p, i) => {
    const bw = 58 + (i % 7) * 2.5;
    const base = { bench: 40 + (i % 5) * 5, squat: 60 + (i % 6) * 7.5, deadlift: 75 + (i % 4) * 10 };
    sessions.forEach((sid, si) => {
      if (si === 2 && i >= 13) return;
      const entries = [{ playerId: p.id, itemCode: 'weight', value: String(Math.round((bw + si * 0.6 + rnd()) * 10) / 10) }];
      if (si !== 1) entries.push({ playerId: p.id, itemCode: 'height', value: String(165 + (i % 8) * 1.5 + si * 0.2) });
      ['bench', 'squat', 'deadlift'].forEach((code) => {
        if (i === 4 && si === 2 && code === 'squat') { entries.push({ playerId: p.id, itemCode: code, reason: '怪我・痛み' }); return; }
        const w = base[code] + si * 2.5 + (rnd() > 0.8 ? -5 : 0);
        entries.push({ playerId: p.id, itemCode: code, weight: String(w), reps: String(5 + Math.floor(rnd() * 3)) });
      });
      if (i === 2 && si === 2) entries[2] = { playerId: p.id, itemCode: 'bench', weight: '40', reps: '12' };
      g.call('api_saveRecords', sid, entries);
    });
  });
  g.call('api_overrideGoal', 'S20261219', players[0].id, 'bench', '60', 'フォーム改善を優先');
  g.call('api_saveAdjustment', 'S20261219', players[1].id, 'squat', 4, '62.5', '8', '3', '腰の張り');
  const admin = g.call('issueLoginCode_', 'admin@example.com', 'dev');
  return { admin: admin.code, coach: coach.login.code };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/exec' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      try { out = g.post(JSON.parse(body || '{}')); } catch (e) { out = { ok: false, error: e.message }; }
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  if (url.pathname === '/dev/code') {
    const r = g.call('issueLoginCode_', url.searchParams.get('email') || 'admin@example.com', 'dev');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r));
    return;
  }
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'content-type': TYPES['.js'] });
    res.end("window.APP_CONFIG = { apiUrl: '/exec' };");
    return;
  }
  let file = path.normalize(path.join(WEB, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});

const port = Number(process.env.PORT || 8080);
server.listen(port, () => {
  console.log('http://localhost:' + port + '/');
  console.log('管理者  admin@example.com  登録コード ' + codes.admin);
  console.log('入力者  coach@example.com  登録コード ' + codes.coach);
});
