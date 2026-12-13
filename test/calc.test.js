const test = require('node:test');
const { Calc, buildCalc_ } = require('../src/Calc.js');
const { calcTestCases_ } = require('../src/CalcTests.js');

for (const c of calcTestCases_(Calc)) {
  test(c.name, () => c.run());
}

test('画面用に埋め込む buildCalc_ のソースからも同じ結果になる', () => {
  // Index.html は buildCalc_.toString() をブラウザに埋め込む。外側の変数に依存していないことを確認する
  const rebuilt = new Function('return (' + buildCalc_.toString() + ')();')();
  for (const c of calcTestCases_(rebuilt)) c.run();
});
