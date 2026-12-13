/**
 * src/*.js を、GAS エディタに貼り付ける1ファイル（コード.gs）にまとめる。
 */
const fs = require('fs');
const path = require('path');

function buildBundle() {
  const srcDir = path.join(__dirname, '..', 'src');
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();
  let gs = '/**\n * 明聖高校野球部 フィジカル測定システム（GAS 側のコード一式）\n' +
    ' * このファイルの中身をすべてコピーして、GAS エディタの「コード.gs」に貼り付けてください。\n' +
    ' * 作成元：src/ ' + files.join(' ') + '\n */\n';
  for (const f of files) {
    gs += '\n// ' + '='.repeat(70) + '\n// ' + f + '\n// ' + '='.repeat(70) + '\n' + fs.readFileSync(path.join(srcDir, f), 'utf8');
  }
  return gs;
}

module.exports = { buildBundle };

if (require.main === module) {
  // npm run sync：アプリ用のコピーを最新にする
  const root = path.join(__dirname, '..');
  fs.copyFileSync(path.join(root, 'src', 'Calc.js'), path.join(root, 'web', 'calc.js'));
  fs.writeFileSync(path.join(root, 'web', 'gas-code.txt'), buildBundle());
  console.log('web/calc.js と web/gas-code.txt を更新しました');
}
