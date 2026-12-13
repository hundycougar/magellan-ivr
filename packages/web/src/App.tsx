import { NavLink, Route, Routes } from "react-router-dom";
import { StartTestPage } from "./pages/StartTestPage";
import { LiveMonitorPage } from "./pages/LiveMonitorPage";
import { ResultsPage, ResultsRunRedirect } from "./pages/ResultsPage";
import { PlanNextPage } from "./pages/PlanNextPage";
import { HistoryPage } from "./pages/HistoryPage";
import { NumberPage } from "./pages/NumberPage";

export function App() {
  return (
    <div className="app-shell">
      <header className="brand-bar">
        <div>
          <h1>Magellan</h1>
          <p>IVR dialer and mapper</p>
        </div>
        <nav className="tabs" aria-label="Primary">
          <NavLink
            to="/"
            end
            className={({ isActive }) => (isActive ? "active" : undefined)}
          >
            Start
          </NavLink>
          <NavLink
            to="/live"
            className={({ isActive }) => (isActive ? "active" : undefined)}
          >
            Live
          </NavLink>
          <NavLink
            to="/results"
            className={({ isActive }) => (isActive ? "active" : undefined)}
          >
            Results
          </NavLink>
          <NavLink
            to="/history"
            className={({ isActive }) => (isActive ? "active" : undefined)}
          >
            History
          </NavLink>
          <NavLink
            to="/plans"
            className={({ isActive }) => (isActive ? "active" : undefined)}
          >
            Plan next
          </NavLink>
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<StartTestPage />} />
        <Route path="/live" element={<LiveMonitorPage />} />
        <Route path="/live/:runId" element={<LiveMonitorPage />} />
        <Route path="/results" element={<ResultsPage />} />
        <Route
          path="/results/n/:destinationId"
          element={<ResultsPage />}
        />
        <Route
          path="/results/n/:destinationId/runs/:runId"
          element={<ResultsPage />}
        />
        <Route path="/results/:runId" element={<ResultsRunRedirect />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/numbers/:destinationId" element={<NumberPage />} />
        <Route path="/plans" element={<PlanNextPage />} />
      </Routes>
    </div>
  );
}
