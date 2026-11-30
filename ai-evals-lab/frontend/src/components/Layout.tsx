import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useHealth, useModules } from "../api/queries";

interface NavItem {
  to: string;
  label: string;
  icon: string;
  testId: string;
  end?: boolean;
}

const LEARN: NavItem[] = [
  { to: "/", label: "Overview", icon: "◫", testId: "nav-overview", end: true },
  { to: "/learn", label: "Learning path", icon: "◷", testId: "nav-learn" },
  { to: "/concepts", label: "Concepts", icon: "❖", testId: "nav-concepts" },
];
const BUILD: NavItem[] = [
  { to: "/playground", label: "Evaluation playground", icon: "⌘", testId: "nav-playground" },
  { to: "/datasets", label: "Datasets", icon: "▤", testId: "nav-datasets" },
  { to: "/evaluators", label: "Evaluators", icon: "◉", testId: "nav-evaluators" },
  { to: "/experiments", label: "Experiments", icon: "⚗", testId: "nav-experiments" },
  { to: "/regression", label: "Regression testing", icon: "⇄", testId: "nav-regression" },
];
const OPERATE: NavItem[] = [
  { to: "/production", label: "Production monitoring", icon: "▥", testId: "nav-production" },
  { to: "/settings", label: "Settings", icon: "⚙", testId: "nav-settings" },
];

const SECTION_LABELS: Record<string, string> = {
  learn: "Learning path",
  concepts: "Concepts",
  playground: "Evaluation playground",
  datasets: "Datasets",
  evaluators: "Evaluators",
  experiments: "Experiments",
  compare: "Comparison",
  regression: "Regression testing",
  production: "Production monitoring",
  settings: "Settings",
};

function Breadcrumbs() {
  const { pathname } = useLocation();
  const parts = pathname.split("/").filter(Boolean);
  const crumbs: { label: string; to: string }[] = [{ label: "Workspace", to: "/" }];
  if (!parts.length) crumbs.push({ label: "Overview", to: "/" });
  let path = "";
  parts.forEach((part) => {
    path += `/${part}`;
    crumbs.push({ label: SECTION_LABELS[part] ?? decodeURIComponent(part), to: path });
  });
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      {crumbs.map((c, i) => (
        <span key={c.to + i}>
          {i > 0 && <span className="crumb-sep">/</span>}
          {i === crumbs.length - 1 ? <strong aria-current="page">{c.label}</strong> : c.label === "Comparison" ? <span>{c.label}</span> : <Link to={c.to}>{c.label}</Link>}
        </span>
      ))}
    </nav>
  );
}

function NavGroup({ label, items, extra }: { label: string; items: NavItem[]; extra?: Record<string, ReactNode> }) {
  return (
    <>
      <div className="nav-label">{label}</div>
      <nav className="navigation" aria-label={label}>
        {items.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-item${isActive ? " active" : ""}`} data-testid={item.testId}>
            <span className="nav-icon" aria-hidden>
              {item.icon}
            </span>
            <span>{item.label}</span>
            {extra?.[item.to]}
          </NavLink>
        ))}
      </nav>
    </>
  );
}

export default function Layout() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const modules = useModules();
  const health = useHealth();

  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const connected = health.data?.status === "ok";
  const progress = modules.data ? (
    <span className="nav-count">
      {modules.data.completed}/{modules.data.total}
    </span>
  ) : null;

  return (
    <div className={`app-shell${open ? " nav-open" : ""}`}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className="sidebar" aria-label="Sidebar">
        <Link className="brand" to="/">
          <span className="brand-mark" aria-hidden>
            e<span>.</span>
          </span>
          <span className="brand-text">
            evals<span>lab</span>
          </span>
        </Link>
        <div className="workspace-select" title="The AI system under test">
          <span className="workspace-icon" aria-hidden>
            ✈
          </span>
          AI Travel Marketplace
        </div>
        <NavGroup label="LEARN" items={LEARN} extra={{ "/learn": progress }} />
        <NavGroup label="BUILD & EVALUATE" items={BUILD} />
        <NavGroup label="OPERATE" items={OPERATE} />
        <div className="sidebar-bottom">
          <div className="connection">
            <span className={`status-dot${connected ? " on" : health.isError ? " off" : ""}`} aria-hidden />
            <span>{connected ? `API connected · v${health.data?.version}` : health.isError ? "API unreachable" : "Connecting to API…"}</span>
          </div>
        </div>
      </aside>
      <div className="sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden />
      <div className="main-content">
        <header className="topbar">
          <button type="button" className="menu-button" onClick={() => setOpen((v) => !v)} aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open}>
            ☰
          </button>
          <Breadcrumbs />
          <div className="top-actions">
            <span className="env-pill">Local lab · data stays on this machine</span>
          </div>
        </header>
        <main id="main" className="page-content" tabIndex={-1}>
          <Outlet />
        </main>
        <footer className="footer">
          AI Evals Lab <span>·</span> Learn LLM evaluation by experimenting with a real AI application
        </footer>
      </div>
    </div>
  );
}
