/**
 * 初心者向けの配布用フォルダを作る（コマンドなしで設定できる形）。
 *   node dev/build-dist.js
 *   → dist/配布用/1_GASに貼り付け/コード.gs   … src/*.js を1ファイルにまとめたもの
 *   → dist/配布用/2_GitHubにアップロード/      … web/ の中身
 *   → dist/配布用/はじめに読む_設定ガイド.html
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', '配布用');
fs.rmSync(out, { recursive: true, force: true });

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    const s = path.join(src, f), d = path.join(dst, f);
    if (fs.statSync(s).isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

// 1. GAS に貼り付ける1ファイル
const gs = require('./bundle.js').buildBundle();
fs.mkdirSync(path.join(out, '1_GASに貼り付け'), { recursive: true });
fs.writeFileSync(path.join(out, '1_GASに貼り付け', 'コード.gs'), gs);

// 2. GitHub にアップロードする画面のファイル
copyDir(path.join(root, 'web'), path.join(out, '2_GitHubにアップロード'));

// 3. ガイド
fs.copyFileSync(path.join(root, 'docs', 'setup-guide.html'), path.join(out, 'はじめに読む_設定ガイド.html'));

console.log('作成しました: ' + out);
