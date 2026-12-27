import type { ReportInput } from './model';

function* records(csv: string) {
  // A sticky match must consume the next whole field, including its delimiter.
  // Only quoted fields can contain commas, newlines or doubled quotes.
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n';
  const field = /(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",\n]*))([,\n])/y;
  let row = 1;
  let line = 1;
  let fields: string[] = [];
  while (field.lastIndex < text.length) {
    const match = field.exec(text);
    if (!match) throw new Error(`Row ${row} has an unexpected or unclosed quote.`);
    const [, quoted, plain = '', delimiter] = match;
    fields.push((quoted?.replaceAll('""', '"') ?? plain).trim());
    if (quoted) line += quoted.split('\n').length - 1;
    if (delimiter === ',') continue;
    if (fields.length > 1 || fields[0] || quoted !== undefined) yield { row, fields };
    fields = [];
    row = ++line;
  }
}

function parseCents(value: string, row: number): number {
  if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?|\.\d{1,2})$/.test(value))
    throw new Error(
      `Row ${row} needs a numeric Amount with up to two decimal places, such as 12.50 or -3.25.`,
    );
  // Append the fractional digits before conversion to avoid rounding decimal money.
  const [units, fraction = ''] = value.replaceAll(',', '').split('.');
  const cents = Number(units + fraction.padEnd(2, '0'));
  // Even the sum of 2,000 maximum amounts fits within a safe integer.
  if (Math.abs(cents) > 99_999_999_999)
    throw new Error(`Row ${row} exceeds the maximum amount of 999,999,999.99 in either direction.`);
  return cents || 0;
}

export function parseExpenses(csv: string): ReportInput {
  const rows = records(csv);
  const first = rows.next();
  if (first.done)
    throw new Error('Add a header with Category and Amount, then at least one expense.');
  const header = first.value.fields.map((label) => label.toLowerCase());
  const category = header.indexOf('category');
  const amount = header.indexOf('amount');
  if (
    category < 0 ||
    amount < 0 ||
    header.lastIndexOf('category') !== category ||
    header.lastIndexOf('amount') !== amount
  )
    throw new Error(
      `Row ${first.value.row} must include Category and Amount exactly once in the header.`,
    );

  const groups = new Map<string, number[]>();
  let count = 0;
  for (const { row, fields } of rows) {
    if (++count > 2000)
      throw new Error(`Row ${row} exceeds the limit of 2,000 expenses per report.`);
    if (fields.length !== header.length)
      throw new Error(
        `Row ${row} has ${fields.length} columns. Expected ${header.length}. Put quotes around values containing commas.`,
      );
    const name = fields[category]!;
    if (!name) throw new Error(`Row ${row} needs a Category.`);
    const cents = parseCents(fields[amount]!, row);
    const entries = groups.get(name);
    if (entries) entries.push(cents);
    else {
      if (groups.size >= 20)
        throw new Error(`Row ${row} exceeds the limit of 20 categories per report.`);
      groups.set(name, [cents]);
    }
  }
  if (!count) throw new Error('Add at least one expense below the header.');
  return { groups: Array.from(groups, ([name, cents]) => ({ name, cents })) };
}

export function exportTotals(rows: { name: string; cents: number }[]): string {
  const lines = rows.map(({ name, cents }) => {
    if (!Number.isSafeInteger(cents))
      throw new Error('Each total must be an integer number of cents.');
    // CSV quoting alone does not stop spreadsheets from interpreting formulas.
    const category = /^(?:[\t\r\n]|\s*[=+@\-＝＋＠－])/.test(name) ? "'" + name : name;
    const digits = Math.abs(cents).toString().padStart(3, '0');
    const amount = `${cents < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
    return `"${category.replaceAll('"', '""')}",${amount}`;
  });
  return ['Category,Amount', ...lines].join('\r\n');
}
