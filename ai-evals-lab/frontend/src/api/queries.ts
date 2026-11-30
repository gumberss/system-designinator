import { useQuery } from "@tanstack/react-query";
import { api, qs } from "./client";
import type {
  Comparison, ComparisonListItem, Concept, DatasetDetail, DatasetSummary, EvaluatorConfig, EvaluatorMeta, Health, ModuleDetail,
  ModulesResponse, Presets, Provider, QualityReport, RunDetail, RunSummary, SystemVersion,
} from "./types";
import { isTerminal } from "./types";

export const keys = {
  systems: ["systems"] as const,
  providers: ["providers"] as const,
  datasets: ["datasets"] as const,
  dataset: (id: string, version?: number | null) => ["dataset", id, version ?? "current"] as const,
  quality: (id: string, version?: number | null) => ["quality", id, version ?? "current"] as const,
  configs: ["evaluator-configs"] as const,
  config: (id: string) => ["evaluator-config", id] as const,
  evaluators: ["evaluators"] as const,
  presets: ["presets"] as const,
  runs: (filters: Record<string, string | undefined> = {}) => ["runs", filters] as const,
  run: (id: string) => ["run", id] as const,
  comparisons: ["comparisons"] as const,
  comparison: (id: string) => ["comparison", id] as const,
  modules: ["learning-modules"] as const,
  module: (slug: string) => ["learning-module", slug] as const,
  concepts: ["concepts"] as const,
  health: ["health"] as const,
};

const STATIC = { staleTime: 5 * 60_000 };

export const useSystems = () => useQuery({ queryKey: keys.systems, queryFn: () => api.get<SystemVersion[]>("/systems"), staleTime: 30_000 });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: () => api.get<Provider[]>("/providers"), staleTime: 30_000 });
export const useDatasets = () => useQuery({ queryKey: keys.datasets, queryFn: () => api.get<DatasetSummary[]>("/datasets") });
export const useDataset = (id: string, version?: number | null) =>
  useQuery({ queryKey: keys.dataset(id, version), queryFn: () => api.get<DatasetDetail>(`/datasets/${encodeURIComponent(id)}${qs({ version })}`), enabled: !!id });
export const useQuality = (id: string, version?: number | null, enabled = true) =>
  useQuery({ queryKey: keys.quality(id, version), queryFn: () => api.get<QualityReport>(`/datasets/${encodeURIComponent(id)}/quality${qs({ version })}`), enabled: !!id && enabled });
export const useConfigs = () => useQuery({ queryKey: keys.configs, queryFn: () => api.get<EvaluatorConfig[]>("/evaluator-configs") });
export const useConfig = (id: string | null) =>
  useQuery({ queryKey: keys.config(id ?? ""), queryFn: () => api.get<EvaluatorConfig>(`/evaluator-configs/${encodeURIComponent(id ?? "")}`), enabled: !!id });
export const useEvaluators = () => useQuery({ queryKey: keys.evaluators, queryFn: () => api.get<EvaluatorMeta[]>("/evaluators"), ...STATIC });
export const usePresets = () => useQuery({ queryKey: keys.presets, queryFn: () => api.get<Presets>("/lab/presets"), ...STATIC });
export const useConcepts = () => useQuery({ queryKey: keys.concepts, queryFn: () => api.get<Concept[]>("/concepts"), ...STATIC });
export const useModules = () => useQuery({ queryKey: keys.modules, queryFn: () => api.get<ModulesResponse>("/learning/modules") });
export const useModule = (slug: string) =>
  useQuery({ queryKey: keys.module(slug), queryFn: () => api.get<ModuleDetail>(`/learning/modules/${encodeURIComponent(slug)}`), enabled: !!slug });
export const useHealth = () => useQuery({ queryKey: keys.health, queryFn: () => api.get<Health>("/health"), refetchInterval: 15_000 });

export const useRuns = (filters: Record<string, string | undefined> = {}, poll = false) =>
  useQuery({
    queryKey: keys.runs(filters),
    queryFn: () => api.get<RunSummary[]>(`/runs${qs({ limit: 100, ...filters })}`),
    refetchInterval: (query) => (poll || (query.state.data ?? []).some((r) => !isTerminal(r.status)) ? 2000 : false),
  });

export const useRun = (id: string | null | undefined) =>
  useQuery({
    queryKey: keys.run(id ?? ""),
    queryFn: () => api.get<RunDetail>(`/runs/${encodeURIComponent(id ?? "")}`),
    enabled: !!id,
    refetchInterval: (query) => (query.state.status === "error" || (query.state.data && isTerminal(query.state.data.status)) ? false : 1000),
  });

export const useComparisons = () => useQuery({ queryKey: keys.comparisons, queryFn: () => api.get<ComparisonListItem[]>("/comparisons") });

export const useComparison = (id: string | null | undefined) =>
  useQuery({
    queryKey: keys.comparison(id ?? ""),
    queryFn: () => api.get<Comparison>(`/comparisons/${encodeURIComponent(id ?? "")}`),
    enabled: !!id,
    refetchInterval: (query) => (query.state.status === "error" || query.state.data?.status === "ready" ? false : 1000),
  });
