import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  Cloud,
  Download,
  FileSpreadsheet,
  Flame,
  Github,
  HelpCircle,
  Laptop,
  Layers,
  LoaderCircle,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { Modal } from '../components';
import { exportTotals, parseExpenses } from './csv';
import { runLocal } from './local';
import {
  AboutDialog,
  AddDialog,
  ClusterDialog,
  ImportDialog,
  download,
  repository,
} from './ReportDialogs';
import type { ReportInput, ReportProgress } from './model';
import './reports.css';

const sample = parseExpenses(`Category,Amount
Housing,920
Housing,88.50
Food & dining,112.50
Food & dining,78.25
Food & dining,124.45
Food & dining,55.00
Food & dining,42.60
Transport,162.10
Transport,45
Transport,32.90
Transport,18
Shopping,118.25
Shopping,43.50
Shopping,26.45
Entertainment,54
Entertainment,18.90
Entertainment,24.50`);
const palette = ['#f36b3d', '#7563d8', '#24a589', '#eab746', '#568bea', '#cf689a'];
const currencyCodes = ['USD', 'EUR', 'GBP', 'INR', 'CAD', 'AUD'];
type Dialog = 'import' | 'add' | 'about' | 'cluster' | 'reset';
type Group = ReportInput['groups'][number];

function Ribbons() {
  return (
    <svg
      className="report-ribbons"
      aria-hidden="true"
      viewBox="0 0 500 260"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="wave" x1="0" x2="1" y1="1" y2="0">
          <stop stopColor="#f67b50" stopOpacity="0" />
          <stop offset=".56" stopColor="#fb6132" />
          <stop offset="1" stopColor="#ffb76d" />
        </linearGradient>
      </defs>
      {Array.from({ length: 36 }, (_, i) => (
        <path
          key={i}
          d={
            'M 50 ' +
            (330 - i * 2) +
            ' C 230 ' +
            (300 - i * 6) +
            ' 298 ' +
            (260 + i * 4) +
            ' 367 ' +
            (136 - i * 1.75) +
            ' S 517 ' +
            (95 + i * 2) +
            ' 570 ' +
            (-50 + i * 4)
          }
          fill="none"
          stroke="url(#wave)"
          strokeWidth="1.25"
        />
      ))}
    </svg>
  );
}

function Breakdown({
  groups,
  jobs,
  currency,
}: {
  groups: Group[];
  jobs: ReportProgress['jobs'];
  currency: (value: number) => string;
}) {
  const rows = groups
    .map((g, i) => ({
      name: g.name,
      cents: jobs[i]?.cents ?? 0,
      color: palette[i % palette.length]!,
    }))
    .sort((a, b) => b.cents - a.cents);
  const visible = rows.slice(0, rows.length > 5 ? 4 : 5);
  if (rows.length > 5)
    visible.push({
      name: 'Remaining groups',
      cents: rows.slice(4).reduce((sum, r) => sum + r.cents, 0),
      color: '#9da8b9',
    });
  const positive = visible.reduce((sum, r) => sum + Math.max(0, r.cents), 0);
  let offset = 0;
  return (
    <section className="report-card report-breakdown">
      <h2>Spending by category</h2>
      <div>
        <div className="report-chart" aria-hidden="true">
          <svg viewBox="0 0 120 120" fill="none" strokeWidth={14}>
            <circle cx="60" cy="60" r="51" stroke="#f2f3f6" />
            {visible.map(({ cents, color }, i) => {
              if (cents <= 0) return null;
              const share = (cents / positive) * 100;
              const start = offset;
              offset += share;
              return (
                <circle
                  key={i}
                  cx="60"
                  cy="60"
                  r="51"
                  pathLength={100}
                  stroke={color}
                  strokeDasharray={Math.max(0, share - (share === 100 ? 0 : 0.75)) + ' 100'}
                  strokeDashoffset={-start}
                  transform="rotate(-90 60 60)"
                />
              );
            })}
          </svg>
          <span>
            <b>{groups.length}</b>
            {groups.length === 1 ? 'Category' : 'Categories'}
          </span>
        </div>
        <ul>
          {visible.map(({ name, cents, color }, i) => (
            <li key={i}>
              <i style={{ background: color }} />
              <span title={name}>{name}</span>
              <b>{jobs.at(-1)?.cents === undefined ? '—' : currency(cents)}</b>
            </li>
          ))}
        </ul>
      </div>
      {rows.some((row) => row.cents < 0) && (
        <small>Net refunds reduce the total. The chart shows positive balances only.</small>
      )}
    </section>
  );
}

export default function Reports() {
  const [input, setInput] = useState(sample);
  const [source, setSource] = useState('Sample data');
  const [code, setCode] = useState('USD');
  const [dialog, setDialog] = useState<Dialog>();
  const [expanded, setExpanded] = useState<string>();
  const [progress, setProgress] = useState<ReportProgress>({ jobs: [] });
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const { groups } = input;
  const count = groups.reduce((sum, g) => sum + g.cents.length, 0);
  const format = new Intl.NumberFormat(code === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: code,
  });
  const money = (cents: number) => format.format(cents / 100);
  const total = progress.jobs.at(-1)?.cents;
  const complete = total !== undefined && !running && !error;
  const connected = !!progress.workflowId;
  const close = () => setDialog(undefined);

  async function run(data: ReportInput, token?: string) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const signal = current.signal;
    setError('');
    setRunning(true);
    setProgress({ jobs: [] });
    const update = (result: ReportProgress) => {
      if (!signal.aborted) setProgress(result);
    };
    try {
      if (!__PAGES__ && token) {
        const { runRemote } = await import('./remote');
        const result = await runRemote(data, token, update, signal);
        if (!signal.aborted) {
          sessionStorage.setItem('taskforge_token', token);
          update(result);
        }
      } else update(await runLocal(data, update, signal));
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      if (current === controller.current) setRunning(false);
    }
  }
  useEffect(() => {
    void run(sample);
    return () => controller.current?.abort();
  }, []);
  function change(data: ReportInput, label: string) {
    close();
    setInput(data);
    setExpanded(undefined);
    setSource(label);
    if (data.groups.length) void run(data);
    else {
      setProgress({ jobs: [] });
      setError('');
    }
  }
  function add(name: string, amount: number) {
    const previous = input === sample ? [] : groups;
    const next = previous.some((g) => g.name === name)
      ? previous.map((g) => (g.name === name ? { name, cents: [...g.cents, amount] } : g))
      : [...previous, { name, cents: [amount] }];
    change({ groups: next }, 'My expenses');
  }
  function remove(name: string, index: number) {
    const next = groups
      .map((g) => (g.name === name ? { name, cents: g.cents.filter((_, i) => i !== index) } : g))
      .filter((g) => g.cents.length);
    change({ groups: next }, input === sample ? 'Edited sample' : 'My expenses');
  }
  function save() {
    if (!complete) return;
    download(
      'expense-report-' + code + '.csv',
      exportTotals(groups.map(({ name }, i) => ({ name, cents: progress.jobs[i]!.cents! }))),
    );
  }
  const finished = progress.jobs.filter((j) => j.status === 'COMPLETED').length;
  return (
    <div className="reports">
      <header className="report-header">
        <div className="report-container">
          <div className="report-logo">
            <span>
              <Flame size={23} fill="currentColor" />
            </span>
            TaskForge
          </div>
          <div className="report-actions">
            <button onClick={() => setDialog('about')} aria-label="How it works">
              <HelpCircle size={17} />
              <span>How it works</span>
            </button>
            <a href={repository} target="_blank" rel="noreferrer" aria-label="GitHub">
              <Github size={18} />
              <span>GitHub</span>
              <ArrowUpRight size={14} />
            </a>
            {!__PAGES__ && (
              <a className="report-dashboard" href="#connect">
                Dashboard <ArrowUpRight size={15} />
              </a>
            )}
          </div>
        </div>
      </header>
      <main className="report-container">
        <div className="report-heading">
          <div>
            <h1>Expense report</h1>
            <p>
              <FileSpreadsheet size={15} />
              <span title={source}>{source}</span> <i /> {count}{' '}
              {count === 1 ? 'expense' : 'expenses'}
              <button
                className="report-reset"
                disabled={running}
                onClick={() => setDialog('reset')}
              >
                {count ? 'Start over' : 'Load sample'}
              </button>
            </p>
          </div>
          <div className="report-actions report-buttons">
            <button
              className="report-button"
              disabled={running}
              onClick={() => setDialog('import')}
            >
              <Upload size={16} /> Import CSV
            </button>
            <button
              className="report-button report-primary"
              disabled={running || count >= 2000}
              onClick={() => setDialog('add')}
            >
              <Plus size={18} /> Add expense
            </button>
          </div>
        </div>
        {error && (
          <div role="alert" className="report-error">
            {error} <button onClick={() => void run(input)}>Recalculate in browser</button>
          </div>
        )}
        <div className="report-top">
          <section className="report-card report-amount">
            <Ribbons />
            <div>
              <h2>Total spent</h2>
              <select
                aria-label="Display currency"
                title="Changes the currency label without converting amounts"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              >
                {currencyCodes.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <strong className={total !== undefined && Math.abs(total) > 999999999 ? 'large' : ''}>
              {complete ? money(total) : running ? 'Calculating…' : '—'}
            </strong>
            <p>
              {complete
                ? 'Across ' + groups.length + (groups.length === 1 ? ' category' : ' categories')
                : count
                  ? 'Waiting for a verified total'
                  : 'Import a CSV or add an expense'}
            </p>
            <button onClick={save} disabled={!complete}>
              <Download size={16} />
              Export CSV
            </button>
          </section>
          <Breakdown groups={groups} jobs={progress.jobs} currency={money} />
        </div>
        <div className="report-bottom">
          <section className="report-card report-categories">
            <div className="report-panel-title">
              <h2>Expense breakdown</h2>
              <span>
                {groups.length} {groups.length === 1 ? 'category' : 'categories'}
              </span>
            </div>
            {groups.length === 0 ? (
              <p className="report-description">Your category totals will appear here.</p>
            ) : (
              <>
                <div className="report-columns">
                  <span>Category</span>
                  <span>Items</span>
                  <span>Amount</span>
                </div>
                {groups.map((group, i) => {
                  const cents = progress.jobs[i]?.cents;
                  const open = expanded === group.name;
                  return (
                    <div key={group.name} className="report-group">
                      <button
                        aria-expanded={open}
                        onClick={() => setExpanded(open ? undefined : group.name)}
                      >
                        <span>
                          <i style={{ background: palette[i % palette.length] }} />
                          {group.name}
                        </span>
                        <span>{group.cents.length}</span>
                        <b>{cents === undefined ? '—' : money(cents)}</b>
                        <ChevronDown size={16} />
                      </button>
                      {open && (
                        <div className="report-items">
                          {group.cents.map((amount, index) => (
                            <div key={index}>
                              <span>
                                {amount < 0 ? 'Refund' : 'Expense'} {index + 1}
                              </span>
                              <span>{money(amount)}</span>
                              <button
                                disabled={running}
                                aria-label={'Remove expense ' + (index + 1) + ' from ' + group.name}
                                onClick={() => remove(group.name, index)}
                              >
                                <Trash2 size={15} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </section>
          <section className="report-card report-run">
            <div className="report-panel-title">
              <h2>Workflow</h2>
              <span role="status" className={complete ? 'report-success' : ''}>
                {complete && <CheckCircle2 size={14} />}
                {complete ? 'Completed' : running ? 'Running' : error ? 'Stopped' : 'Idle'}
              </span>
            </div>
            <div className="report-run-meta">
              {connected ? <Cloud size={17} /> : <Laptop size={17} />}
              <span>{connected ? 'C++ workers' : 'Browser workers'}</span>
              <small>
                {finished} / {progress.jobs.length} jobs
              </small>
            </div>
            <ol>
              {progress.jobs.map((job, i) => (
                <li key={job.key}>
                  <i className={job.status === 'COMPLETED' ? 'done' : ''}>
                    {job.status === 'COMPLETED' ? (
                      <Check size={12} strokeWidth={3} />
                    ) : job.status === 'RUNNING' ? (
                      <LoaderCircle size={13} className="spin" />
                    ) : (
                      <CircleDashed size={12} />
                    )}
                  </i>
                  <span>{job.key === 'total' ? 'Final total' : groups[i]?.name}</span>
                  <small title={job.worker}>
                    {job.worker
                      ? (connected ? 'Worker ' + job.worker.slice(0, 8) : job.worker) +
                        ' · ' +
                        job.attempts +
                        (job.attempts === 1 ? ' try' : ' tries')
                      : job.status.toLowerCase().replaceAll('_', ' ')}
                  </small>
                </li>
              ))}
            </ol>
            {connected && (
              <p className="report-id">
                Workflow <code>{progress.workflowId}</code>
              </p>
            )}
            <div className="report-run-controls">
              {running ? (
                <button
                  className="report-button"
                  onClick={() => {
                    controller.current?.abort();
                    setError(
                      connected
                        ? 'Cancellation requested. Check the dashboard for the final job status.'
                        : 'Calculation stopped.',
                    );
                  }}
                >
                  Stop run
                </button>
              ) : (
                <>
                  <button
                    className="report-button"
                    disabled={!count}
                    onClick={() => void run(input)}
                  >
                    <RotateCcw size={15} />
                    {connected ? 'Run in browser' : 'Run again'}
                  </button>
                  {!__PAGES__ && (
                    <button
                      className="report-button"
                      disabled={!count}
                      onClick={() => setDialog('cluster')}
                    >
                      <Layers size={15} />
                      Run on cluster
                    </button>
                  )}
                  {__PAGES__ && (
                    <button className="report-learn" onClick={() => setDialog('about')}>
                      See the backend <ArrowUpRight size={15} />
                    </button>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
        <footer className="report-footer">
          {__PAGES__
            ? 'All calculations run in this browser. Your expenses stay on this device.'
            : 'Calculations run in this browser unless you choose Run on cluster.'}{' '}
          Export your report before leaving the page.
        </footer>
      </main>
      {dialog === 'import' && <ImportDialog close={close} accept={change} />}
      {dialog === 'add' && (
        <AddDialog input={input} replaceSample={input === sample} close={close} add={add} />
      )}
      {dialog === 'about' && <AboutDialog close={close} />}
      {dialog === 'cluster' && !__PAGES__ && (
        <ClusterDialog
          close={close}
          run={(token) => {
            close();
            void run(input, token);
          }}
        />
      )}
      {dialog === 'reset' && (
        <Modal title="Start a new report" onClose={close}>
          <p className="report-description">
            This replaces your current list in this tab. Previously submitted workflows remain in
            the project.
          </p>
          <footer>
            <button className="button secondary" onClick={() => change(sample, 'Sample data')}>
              Load sample
            </button>
            <button
              className="button primary"
              onClick={() => change({ groups: [] }, 'My expenses')}
            >
              Start empty
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
