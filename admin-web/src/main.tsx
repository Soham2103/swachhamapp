import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import './styles.css';
import { session } from './api';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Invoices from './pages/Invoices';
import Outstanding from './pages/Outstanding';

function RequireAuth() {
  return session.token() ? <Layout /> : <Navigate to="/login" replace />;
}

function Layout() {
  const navigate = useNavigate();
  const user = session.user();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Swachham<span>Super Admin</span></div>
        <nav>
          <NavLink to="/" end>Dashboard</NavLink>
          <NavLink to="/invoices">Invoices</NavLink>
          <NavLink to="/outstanding">Outstanding</NavLink>
        </nav>
        <div className="sidebar-foot">
          <div className="muted small">{user?.name || user?.username || 'Signed in'}</div>
          <button className="link" onClick={() => { session.clear(); navigate('/login'); }}>Sign out</button>
        </div>
      </aside>
      <main className="content"><Outlet /></main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<RequireAuth />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/outstanding" element={<Outstanding />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </React.StrictMode>
);
