import assert from 'node:assert/strict';
import test from 'node:test';
import { exportTotals, parseExpenses } from '../../apps/web/src/reports/csv.js';

test('expense import handles reordered headers, BOM, CRLF, whitespace and quoted fields', () => {
  const csv = [
    '\uFEFF Date, "AMOUNT" ,Description, category ',
    '2026-04-10,"1,234.56","Two fares, train and bus","Travel, local"',
    '2026-04-11, -0.29, "Refund\r\nfrom store" ,"Food ""market"""',
    '  ',
    '2026-04-12,+3.5,, "Travel, local" ',
  ].join('\r\n');
  assert.deepEqual(parseExpenses(csv), {
    groups: [
      { name: 'Travel, local', cents: [123456, 350] },
      { name: 'Food "market"', cents: [-29] },
    ],
  });
});

test('amounts preserve cents including tiny refunds, decimal fractions and signed zero', () => {
  const values = ['1.15', '0.29', '1', '.05', '-.01', '-0.00', '"-999,999,999.99"'];
  const data = values.map((value) => `A,${value}`).join('\n');
  assert.deepEqual(
    parseExpenses('Category,Amount\n' + data).groups[0]?.cents,
    [115, 29, 100, 5, -1, 0, -99_999_999_999],
  );
});

test('empty files, ambiguous headers and malformed records are rejected with useful errors', () => {
  for (const header of [
    '',
    'Category,Total',
    'Cost,Amount',
    'Category,amount,Amount',
    'Category,Amount,CATEGORY',
  ])
    assert.throws(() => parseExpenses(header), /Category and Amount/);
  assert.throws(() => parseExpenses('Category,Amount\r\n   \r\n'), /at least one expense/);
  for (const [body, error] of [
    [' ,1', /Row 2.*Category/],
    ['Food', /Row 2.*columns/],
    ['Food,1,234.50', /Row 2.*quotes/],
    ['"Food,1', /Row 2.*quote/],
    ['Fo"od,1', /Row 2.*quote/],
    ['"Food"oops,1', /Row 2.*quote/],
    ['"Food\nand drink",1\n\nBooks,bad', /Row 5.*Amount/],
  ] as const)
    assert.throws(() => parseExpenses('Category,Amount\n' + body), error);
});

test('invalid amounts are never silently rounded, truncated or converted to zero', () => {
  for (const amount of [
    '',
    '""',
    ' ',
    '12.345',
    '1e2',
    'NaN',
    'Infinity',
    '0xFF',
    '.',
    '+',
    '$5',
    '"12,34.56"',
    '9.00x',
  ])
    assert.throws(() => parseExpenses(`Category,Amount\nA,${amount}`), /Row 2.*Amount/);
  for (const amount of ['1000000000', '-1000000000', '9'.repeat(500)])
    assert.throws(() => parseExpenses(`Category,Amount\nA,${amount}`), /Row 2.*maximum/);
});

test('expense and category limits include the last valid row', () => {
  const csv = 'Category,Amount\n' + 'A,999999999.99\n'.repeat(2000);
  const total = parseExpenses(csv).groups[0]?.cents.reduce((sum, n) => sum + n, 0);
  assert.equal(total, 199_999_999_998_000);
  assert.throws(() => parseExpenses(csv + 'A,1'), /Row 2002.*2,000 expenses/);
  const groups = 'Category,Amount\n' + Array.from({ length: 20 }, (_, i) => `A${i},1\n`).join('');
  assert.equal(parseExpenses(groups + 'A0,1').groups.length, 20);
  assert.throws(() => parseExpenses(groups + 'B,1'), /Row 22.*20 categories/);
});

test('totals export uses decimal cents, escapes CSV text and neutralizes formula categories', () => {
  const rows = [
    { name: 'Train, "local"', cents: -9 },
    { name: 'Books', cents: 1250 },
  ];
  const csv = exportTotals(rows);
  assert.equal(csv, 'Category,Amount\r\n"Train, ""local""",-0.09\r\n"Books",12.50');
  assert.deepEqual(
    parseExpenses(csv).groups,
    rows.map(({ name, cents }) => ({ name, cents: [cents] })),
  );
  for (const name of ['=1+1', '   +1', '-5', '@SUM(A1)', '\t=1', '\r=2', '\n=3', '＝1'])
    assert.ok(exportTotals([{ name, cents: -1 }]).includes(`"'${name}",-0.01`));
  assert.throws(() => exportTotals([{ name: 'Invalid', cents: 1.5 }]), /integer/);
});
