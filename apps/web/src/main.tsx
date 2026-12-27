import React, { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import Reports from './reports/Reports';

const Dashboard = __PAGES__ ? null : lazy(() => import('./App'));
function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const change = () => {
      setHash(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const dashboard = Dashboard && hash === '#connect';
  useEffect(() => {
    document.title = dashboard ? 'TaskForge · Operations' : 'TaskForge · Expense reports';
  }, [dashboard]);
  return dashboard && Dashboard ? (
    <Suspense fallback={<p role="status">Opening the dashboard…</p>}>
      <Dashboard />
    </Suspense>
  ) : (
    <Reports />
  );
}
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
