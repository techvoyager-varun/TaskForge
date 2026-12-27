import { useState, type FormEvent } from 'react';
import { ArrowUpRight, FileUp, LockKeyhole } from 'lucide-react';
import { Modal } from '../components';
import { exportTotals, parseExpenses } from './csv';
import type { ReportInput } from './model';

export const repository = 'https://github.com/techvoyager-varun/TaskForge';
export function download(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
type DialogProps = { close: () => void };
export function ImportDialog({
  close,
  accept,
}: { accept: (input: ReportInput, name: string) => void } & DialogProps) {
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  async function read(file?: File) {
    if (!file || reading) return;
    setReading(true);
    try {
      if (file.size > 2 * 1024 * 1024) throw Error('Choose a CSV smaller than 2 MB.');
      const data = parseExpenses(await file.text());
      accept(data, file.name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }
  return (
    <Modal title="Import expenses" onClose={close}>
      <p className="report-description">
        Choose a CSV with <b>Category</b> and <b>Amount</b> columns. Extra columns are ignored.
        Importing replaces the current list.
      </p>
      <label
        className="report-drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void read(e.dataTransfer.files[0]);
        }}
      >
        <FileUp size={26} />
        <strong>{reading ? 'Reading file…' : 'Choose CSV or drop it here'}</strong>
        <span>2 MB · 2,000 expenses · 20 categories</span>
        <input
          type="file"
          disabled={reading}
          accept=".csv,text/csv"
          onChange={(e) => {
            void read(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <p className="report-description">
        Use a single currency and up to two decimal places. Enter refunds as negative amounts.
      </p>
      <button
        className="text-button"
        onClick={() =>
          download(
            'expense-template.csv',
            exportTotals([
              { name: 'Groceries', cents: 3245 },
              { name: 'Transport', cents: 850 },
            ]),
          )
        }
      >
        Download CSV template
      </button>
    </Modal>
  );
}

export function AddDialog({
  input,
  replaceSample,
  close,
  add,
}: {
  input: ReportInput;
  replaceSample: boolean;
  add: (name: string, amount: number) => void;
} & DialogProps) {
  const [error, setError] = useState('');
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('category')).trim();
    const amount = String(fields.get('amount')).trim();
    try {
      if (!name) throw Error('Enter a category.');
      if (input.groups.length >= 20 && !input.groups.some((g) => g.name === name))
        throw Error('Use an existing category. Each report supports 20 categories.');
      const record = '"' + name.replaceAll('"', '""') + '","' + amount.replaceAll('"', '""') + '"';
      const cents = parseExpenses('Category,Amount\n' + record).groups[0]!.cents[0]!;
      add(name, cents);
    } catch (e) {
      setError((e as Error).message.replace(/^Row 2 needs a numeric Amount/, 'Enter an amount'));
    }
  }
  return (
    <Modal title="Add expense" onClose={close}>
      {replaceSample && (
        <p className="report-description">
          Your first expense starts a new report and replaces the sample data.
        </p>
      )}
      <form onSubmit={save}>
        <label>
          Category
          <input
            name="category"
            required
            maxLength={80}
            placeholder="Groceries"
            list="categories"
            autoFocus
          />
        </label>
        <datalist id="categories">
          {input.groups.map((g) => (
            <option key={g.name} value={g.name} />
          ))}
        </datalist>
        <label>
          Amount
          <input required name="amount" inputMode="decimal" placeholder="0.00" />
        </label>
        <p className="report-description">Use a negative amount for a refund.</p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer>
          <button type="button" className="button secondary" onClick={close}>
            Cancel
          </button>
          <button className="button primary">Add expense</button>
        </footer>
      </form>
    </Modal>
  );
}

export function AboutDialog({ close }: DialogProps) {
  return (
    <Modal title="How TaskForge runs a report" wide onClose={close}>
      <div className="report-explainer">
        <p>
          This page groups expenses locally. Two browser workers can calculate category totals in
          parallel. The last job waits for the categories and sums the original amounts. All
          calculations use integer cents.
        </p>
        <h3>What changes on the cluster?</h3>
        <p>
          The Express API saves a workflow in PostgreSQL. Schedulers assign jobs to C++ workers with
          expiring leases. If a worker disappears, another can retry its job. The report checks
          every returned sum before enabling export.
        </p>
        <a href="./workflow.png" target="_blank" rel="noreferrer">
          <img
            src="./workflow.png"
            width="1440"
            height="940"
            alt="A completed six-job expense workflow in the TaskForge dashboard"
          />
        </a>
        <small>Example from a running Docker stack. Open the image for a closer look.</small>
        <p>
          {__PAGES__
            ? 'This public version processes data only in your browser. Run TaskForge locally to try your own cluster.'
            : 'Choose Run on cluster to send a report to your project. Open Workflows in the dashboard to inspect each attempt.'}
        </p>
        <a
          className="text-button"
          href={repository + '#run-locally'}
          target="_blank"
          rel="noreferrer"
        >
          Setup instructions <ArrowUpRight size={16} />
        </a>
      </div>
    </Modal>
  );
}

export function ClusterDialog({ close, run }: { run: (token: string) => void } & DialogProps) {
  const [token, setToken] = useState(() => sessionStorage.getItem('taskforge_token') ?? '');
  return (
    <Modal title="Run on cluster" onClose={close}>
      <p className="report-description">
        Your TaskForge project will store amounts in cents and the results. Category labels, file
        names and descriptions stay in this tab.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(token.trim());
        }}
      >
        <label>
          Project access token
          <input
            required
            autoComplete="off"
            type="password"
            placeholder="tf_…"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <p className="report-description">
          <LockKeyhole size={14} /> The dashboard will use this token for the current tab after a
          successful run.
        </p>
        <footer>
          <button className="button secondary" type="button" onClick={close}>
            Cancel
          </button>
          <button className="button primary" disabled={!token.trim()}>
            Start workflow
          </button>
        </footer>
      </form>
    </Modal>
  );
}
