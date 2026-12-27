import { useState, useEffect, useEffectEvent, useCallback, useRef, type FormEvent } from 'react';
import {
  Flame,
  LayoutDashboard,
  ListTodo,
  Cpu,
  GitBranch,
  Layers,
  ArchiveX,
  ChartNoAxesCombined,
  Settings,
  Plus,
  Search,
  ChevronRight,
  ChevronLeft,
  PanelLeftClose,
  Menu,
  RefreshCw,
  ArrowRight,
  ArrowLeft,
  LogOut,
} from 'lucide-react';
import { api, ApiError, get } from './api';
import { Busy, Empty, JobTable, Modal } from './components';
import { JobDialog } from './JobDialog';
import { SubmitDialog } from './SubmitDialog';
import { WorkflowView } from './WorkflowView';
import { OverviewView, WorkersView, QueuesView, MetricsView, SettingsView } from './views';
import type { Job, Queue, Worker, Workflow, Overview, Project, Page } from './types';
const pages = [
  { name: 'Overview', Icon: LayoutDashboard },
  { name: 'Jobs', Icon: ListTodo },
  { name: 'Workflows', Icon: GitBranch },
  { name: 'Workers', Icon: Cpu },
  { name: 'Queues', Icon: Layers },
  { name: 'Dead letters', Icon: ArchiveX },
  { name: 'Metrics', Icon: ChartNoAxesCombined },
  { name: 'Settings', Icon: Settings },
];
const subtitles: Record<string, string> = {
  Overview: 'Your execution platform, at a glance.',
  Jobs: 'Track every job from submission to completion.',
  Workflows: 'Build dependencies. Run work in parallel.',
  Workers: 'Monitor the processes that execute your jobs.',
  Queues: 'Keep workloads organized and concurrency under control.',
  'Dead letters': 'Inspect jobs that have exhausted their execution budget.',
  Metrics: 'Understand throughput and end-to-end latency.',
  Settings: 'Manage your project connection and queues.',
};
export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('taskforge_token') ?? '');
  const [expired, setExpired] = useState(false);
  const disconnect = useCallback((expired = false) => {
    sessionStorage.removeItem('taskforge_token');
    setToken('');
    setExpired(expired);
  }, []);
  // Unmount all project state, including open dialogs and previous requests, on disconnect.
  return token ? (
    <Workspace token={token} disconnect={disconnect} />
  ) : (
    <Connect
      expired={expired}
      onConnect={(value) => {
        sessionStorage.setItem('taskforge_token', value);
        setToken(value);
      }}
    />
  );
}
function Workspace({
  token,
  disconnect,
}: {
  token: string;
  disconnect: (expired?: boolean) => void;
}) {
  const [page, setPage] = useState('Overview');
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [project, setProject] = useState<Project>();
  const [overview, setOverview] = useState<Overview>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [queues, setQueues] = useState<Queue[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);
  const request = useRef<AbortController | null>(null);
  const [loaded, setLoaded] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (search === query) return;
    const timer = setTimeout(() => {
      setCursor(null);
      setPrevious([]);
      setQuery(search);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, query]);
  const view = JSON.stringify([page, query, status, cursor]);
  const load = useCallback(
    async (snapshot?: Overview, background = false) => {
      if (background && request.current) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const params = new URLSearchParams({ limit: page === 'Overview' ? '6' : '30' });
      if (query.trim()) params.set('q', query.trim());
      if (page === 'Dead letters') params.set('status', 'DEAD_LETTERED');
      else if (status && page === 'Jobs') params.set('status', status);
      if (cursor) params.set('cursor', cursor);
      const showJobs = ['Overview', 'Jobs', 'Dead letters'].includes(page);
      const showWorkers = page === 'Overview' || page === 'Workers';
      try {
        const [p, o, j, q, w, f] = await Promise.all([
          !snapshot && get<{ data: Project }>(token, '/project', signal),
          snapshot ? { data: snapshot } : get<{ data: Overview }>(token, '/overview', signal),
          showJobs && get<Page<Job>>(token, '/jobs?' + params, signal),
          (!snapshot || page === 'Overview' || page === 'Queues' || page === 'Settings') &&
            get<{ data: Queue[] }>(token, '/queues', signal),
          showWorkers && get<{ data: Worker[] }>(token, '/workers', signal),
          page === 'Workflows' && get<Page<Workflow>>(token, '/workflows?' + params, signal),
        ]);
        if (signal.aborted) return;
        if (p) setProject(p.data);
        setOverview(o.data);
        if (j) setJobs(j.data);
        setNextCursor(j ? j.next_cursor : f ? f.next_cursor : null);
        if (q) setQueues(q.data);
        if (w) setWorkers(w.data);
        if (f) setWorkflows(f.data);
        setLoaded(view);
        setError('');
      } catch (e) {
        if (signal.aborted) return;
        controller.abort();
        if (e instanceof ApiError && e.status === 401) {
          disconnect(true);
          return;
        }
        setError((e as Error).message);
      } finally {
        if (request.current === controller) request.current = null;
      }
    },
    [token, query, status, cursor, page, view, disconnect],
  );
  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load, revision]);
  // Keep one stream per project while filters, pages and cursors change.
  const update = useEffectEvent((data?: Overview) => void load(project ? data : undefined, true));
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    let lastSnapshot = 0;
    async function stream() {
      try {
        const response = await fetch('/api/v1/events', {
          headers: { Authorization: 'Bearer ' + token },
          signal: abort.signal,
        });
        if (disposed) return;
        if (response.status === 401) {
          disconnect(true);
          return;
        }
        if (!response.ok || !response.body) throw new Error('Live stream unavailable');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!disposed) {
          const { value, done } = await reader.read();
          if (done || disposed) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const line = frame.split('\n').find((x) => x.startsWith('data: '));
            if (line) {
              lastSnapshot = Date.now();
              setConnected(true);
              update(JSON.parse(line.slice(6)) as Overview);
            }
          }
        }
      } catch {
        // A failed stream and a normal stream expiry both need a fresh connection.
      }
      if (!disposed) {
        setConnected(false);
        timer = setTimeout(() => void stream(), 3000);
      }
    }
    void stream();
    const fallback = setInterval(() => {
      if (!disposed && Date.now() - lastSnapshot >= 10000) {
        setConnected(false);
        update();
      }
    }, 10000);
    return () => {
      disposed = true;
      abort.abort();
      clearTimeout(timer);
      clearInterval(fallback);
    };
  }, [token, disconnect]);
  const closeJob = useCallback(() => setSelected(undefined), []);
  const closeSubmit = useCallback(() => setSubmitting(false), []);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const navigate = (name: string) => {
    setMenuOpen(false);
    window.scrollTo(0, 0);
    setPage(name);
    setCursor(null);
    setPrevious([]);
    setSearch('');
    setQuery('');
    setStatus('');
    if (name !== page) setError('');
  };
  const navigation = (
    <nav aria-label="Main navigation">
      {pages.map(({ name, Icon }) => (
        <button
          key={name}
          title={name}
          aria-label={name}
          aria-current={page === name ? 'page' : undefined}
          className={page === name ? 'active' : ''}
          onClick={() => navigate(name)}
        >
          <Icon size={19} />
          <span>{name}</span>
          {name === 'Dead letters' && !!overview?.counts.DEAD_LETTERED && (
            <b>{overview.counts.DEAD_LETTERED}</b>
          )}
        </button>
      ))}
    </nav>
  );
  const paging = loaded !== view || search !== query;
  const pagination = (
    <div className="pagination">
      <span>Page {previous.length + 1} · Newest first</span>
      <div className="row">
        <button
          className="button secondary"
          disabled={paging || !previous.length}
          onClick={() => {
            setCursor(previous.at(-1) ?? null);
            setPrevious(previous.slice(0, -1));
          }}
        >
          <ChevronLeft size={15} />
          Previous
        </button>
        <button
          className="button secondary"
          disabled={paging || !nextCursor}
          onClick={() => {
            setPrevious([...previous, cursor]);
            setCursor(nextCursor);
          }}
        >
          Next
          <ChevronRight size={15} />
        </button>
      </div>
    </div>
  );
  return (
    <div className={'app-shell ' + (collapsed ? 'sidebar-collapsed' : '')}>
      <aside id="sidebar" className="sidebar">
        <a
          className="brand"
          aria-label="TaskForge overview"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate('Overview');
          }}
        >
          <span className="brand-mark">
            <Flame size={23} fill="currentColor" />
          </span>
          <span>
            TaskForge<small>EXECUTION PLATFORM</small>
          </span>
        </a>
        <button className="project-switch" onClick={() => navigate('Settings')}>
          <span className="project-avatar">{project?.name.slice(0, 1).toUpperCase() ?? 'T'}</span>
          <span>
            <strong>{project?.name ?? 'Connecting…'}</strong>
            <small>Project workspace</small>
          </span>
          <ChevronRight size={15} />
        </button>
        <span className="nav-label">WORKSPACE</span>
        {navigation}
        <a className="reports-link" href="#reports" title="Expense reports">
          <ArrowLeft size={17} />
          <span>Expense reports</span>
        </a>
        <div className="sidebar-bottom">
          <div className="engine-note">
            <span className="orange-dot" />
            <div>
              <strong>Built for dependable work</strong>
              <p>C++ engine · PostgreSQL storage</p>
            </div>
          </div>
          <button
            className="account"
            onClick={() => disconnect()}
            title="Disconnect project"
            aria-label="Disconnect project"
          >
            <span className="account-avatar">{project?.name.slice(0, 1).toUpperCase() ?? 'T'}</span>
            <span>
              <strong>{project?.name ?? 'Project'}</strong>
              <small>Project access token</small>
            </span>
            <LogOut size={16} />
          </button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="row">
            <button
              className="icon-button sidebar-toggle"
              aria-label="Toggle sidebar"
              aria-controls="sidebar"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed(!collapsed)}
            >
              <PanelLeftClose size={19} />
            </button>
            <button
              className="icon-button menu-toggle"
              aria-label="Open navigation"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(true)}
            >
              <Menu size={21} />
            </button>
            <strong className="mobile-project">{project?.name ?? 'TaskForge'}</strong>
            <span className="breadcrumb">
              Workspace
              <ChevronRight size={13} />
              <strong>{page}</strong>
            </span>
          </div>
          <div className="row">
            <span className={'connection ' + (connected ? 'connected' : '')}>
              <i />
              {connected ? 'Live connection' : 'Reconnecting'}
            </span>
            <button className="icon-button" onClick={refresh} aria-label="Refresh data">
              <RefreshCw size={17} />
            </button>
            <span className="header-avatar">{project?.name.slice(0, 1).toUpperCase() ?? 'T'}</span>
          </div>
        </header>
        <main>
          <div className="page-heading">
            <div>
              <div className="eyebrow">WORKSPACE / {page.toUpperCase()}</div>
              <h1>{page === 'Overview' ? 'Project overview' : page}</h1>
              <p>{subtitles[page]}</p>
            </div>
            {!['Workflows', 'Settings'].includes(page) && (
              <button
                className="button primary"
                disabled={!queues.length}
                onClick={() => setSubmitting(true)}
              >
                <Plus size={17} />
                Submit job
              </button>
            )}
          </div>
          {error && (
            <p className="error" role="alert">
              {error}. Previously loaded data may be out of date.
            </p>
          )}
          {!overview ||
          !project ||
          (loaded !== view && !['Jobs', 'Dead letters'].includes(page)) ? (
            !error && <Busy />
          ) : (
            <>
              {page === 'Overview' && (
                <OverviewView
                  overview={overview}
                  live={connected && !error}
                  jobs={jobs}
                  queues={queues}
                  workers={workers}
                  openJob={setSelected}
                  showJobs={() => navigate('Jobs')}
                />
              )}
              {['Jobs', 'Dead letters'].includes(page) && (
                <section className="panel">
                  <div className="jobs-toolbar">
                    <div className="search-field">
                      <Search size={17} />
                      <input
                        aria-label="Search jobs"
                        maxLength={100}
                        placeholder="Search handler or job ID…"
                        value={search}
                        onChange={(e) => {
                          setSearch(e.target.value);
                        }}
                      />
                    </div>
                    {page === 'Jobs' && (
                      <select
                        aria-label="Filter job status"
                        value={status}
                        onChange={(e) => {
                          setStatus(e.target.value);
                          setCursor(null);
                          setPrevious([]);
                        }}
                      >
                        <option value="">All statuses</option>
                        {[
                          'PENDING',
                          'READY',
                          'RUNNING',
                          'COMPLETED',
                          'RETRY_WAIT',
                          'CANCEL_REQUESTED',
                          'CANCELLED',
                          'DEAD_LETTERED',
                        ].map((s) => (
                          <option key={s} value={s}>
                            {s.toLowerCase().replaceAll('_', ' ')}
                          </option>
                        ))}
                      </select>
                    )}
                    {!paging && (
                      <span className="muted small">
                        {jobs.length} {jobs.length === 1 ? 'job' : 'jobs'} on this page
                      </span>
                    )}
                  </div>
                  {loaded !== view ? (
                    !error && <Busy />
                  ) : !jobs.length && (query || status || previous.length) ? (
                    <Empty title="No matching jobs">
                      Try a different filter or return to an earlier page.
                    </Empty>
                  ) : !jobs.length && page === 'Dead letters' ? (
                    <Empty title="No dead letters">
                      Jobs appear here once they have exhausted all attempts.
                    </Empty>
                  ) : (
                    <JobTable jobs={jobs} queues={queues} onOpen={setSelected} />
                  )}
                  {pagination}
                </section>
              )}
              {page === 'Workers' && <WorkersView workers={workers} />}
              {page === 'Queues' && <QueuesView queues={queues} />}
              {page === 'Metrics' && <MetricsView overview={overview} token={token} />}
              {page === 'Workflows' && (
                <WorkflowView
                  token={token}
                  workflows={workflows}
                  pagination={nextCursor || previous.length ? pagination : null}
                  queues={queues}
                  refresh={refresh}
                  openJob={setSelected}
                />
              )}
              {page === 'Settings' && (
                <SettingsView
                  token={token}
                  project={project}
                  queues={queues}
                  refresh={refresh}
                  disconnect={() => disconnect()}
                />
              )}
            </>
          )}
          <footer className="page-footer">
            <span>
              TaskForge <b>v0.1</b>
            </span>
            <span>
              {overview
                ? 'Last measured ' + new Date(overview.measured_at).toLocaleTimeString()
                : 'Connecting to your project'}
            </span>
          </footer>
        </main>
      </div>
      {menuOpen && (
        <Modal title="Workspace" onClose={() => setMenuOpen(false)}>
          <div className="mobile-menu">
            {navigation}
            <a className="reports-link" href="#reports">
              <ArrowLeft size={17} /> Expense reports
            </a>
            <button onClick={() => disconnect()}>
              <LogOut size={19} />
              Disconnect project
            </button>
          </div>
        </Modal>
      )}
      {selected && <JobDialog token={token} id={selected} onClose={closeJob} onChanged={refresh} />}
      {submitting && (
        <SubmitDialog
          token={token}
          queues={queues}
          onClose={closeSubmit}
          onSubmitted={(id) => {
            setSubmitting(false);
            setSelected(id);
            refresh();
          }}
        />
      )}
    </div>
  );
}
function Connect({ onConnect, expired }: { onConnect: (token: string) => void; expired: boolean }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(
    expired ? 'This project token is no longer valid. Enter a new token to reconnect.' : '',
  );
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(token.trim(), '/project');
      onConnect(token.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="connect-screen">
      <section className="connect-card">
        <a className="connect-brand" href="#reports" aria-label="Back to expense reports">
          <span className="brand-mark">
            <Flame size={28} fill="currentColor" />
          </span>
          <strong>TaskForge</strong>
        </a>
        <span className="eyebrow">DISTRIBUTED EXECUTION, MADE VISIBLE</span>
        <h1>
          Good work starts
          <br />
          with a connection.
        </h1>
        <p>
          Manage asynchronous jobs, watch your workers, and orchestrate workflows from one
          workspace.
        </p>
        <form onSubmit={(e) => void submit(e)}>
          <label>
            Project access token
            <input
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="tf_…"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy}>
            {busy ? 'Connecting…' : 'Open workspace'}
            <ArrowRight size={17} />
          </button>
        </form>
        <p className="connect-footnote">
          Use the token generated when your project was created. It stays in this browser session.
        </p>
        <a className="reports-link" href="#reports">
          <ArrowLeft size={16} /> Back to expense reports
        </a>
      </section>
      <div className="connect-decoration" aria-hidden="true">
        <div className="decor-node">submit</div>
        <div className="decor-line" />
        <div className="decor-node orange">schedule</div>
        <div className="decor-line" />
        <div className="decor-node">execute</div>
        <span>Durable by design.</span>
      </div>
    </main>
  );
}
