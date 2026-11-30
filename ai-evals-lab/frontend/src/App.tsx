import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import { Skeleton } from "./components/ui";
import Overview from "./pages/Overview";

const Learn = lazy(() => import("./pages/Learn"));
const ModulePage = lazy(() => import("./pages/ModulePage"));
const Concepts = lazy(() => import("./pages/Concepts"));
const Playground = lazy(() => import("./pages/Playground"));
const Datasets = lazy(() => import("./pages/Datasets"));
const DatasetPage = lazy(() => import("./pages/DatasetPage"));
const Evaluators = lazy(() => import("./pages/Evaluators"));
const Experiments = lazy(() => import("./pages/Experiments"));
const RunPage = lazy(() => import("./pages/RunPage"));
const ComparePage = lazy(() => import("./pages/ComparePage"));
const Regression = lazy(() => import("./pages/Regression"));
const Production = lazy(() => import("./pages/Production"));
const Settings = lazy(() => import("./pages/Settings"));
const NotFound = lazy(() => import("./pages/NotFound"));

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Overview />} />
        <Route path="learn" element={<Page el={<Learn />} />} />
        <Route path="learn/:slug" element={<Page el={<ModulePage />} />} />
        <Route path="concepts" element={<Page el={<Concepts />} />} />
        <Route path="playground" element={<Page el={<Playground />} />} />
        <Route path="datasets" element={<Page el={<Datasets />} />} />
        <Route path="datasets/:id" element={<Page el={<DatasetPage />} />} />
        <Route path="evaluators" element={<Page el={<Evaluators />} />} />
        <Route path="experiments" element={<Page el={<Experiments />} />} />
        <Route path="experiments/compare/:id" element={<Page el={<ComparePage />} />} />
        <Route path="experiments/:runId" element={<Page el={<RunPage />} />} />
        <Route path="regression" element={<Page el={<Regression />} />} />
        <Route path="production" element={<Page el={<Production />} />} />
        <Route path="settings" element={<Page el={<Settings />} />} />
        <Route path="*" element={<Page el={<NotFound />} />} />
      </Route>
    </Routes>
  );
}

function Page({ el }: { el: React.ReactElement }) {
  return <Suspense fallback={<Skeleton lines={8} />}>{el}</Suspense>;
}
