import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys, useDatasets } from "../api/queries";
import type { DatasetDetail, TaskType } from "../api/types";
import { MetricLabel } from "../components/MetricInfo";
import { QualityBadge } from "../components/QualityReport";
import { useApiMutation, useToast } from "../components/Toast";
import { Badge, Card, EmptyState, ErrorState, Field, PageHeader, Skeleton } from "../components/ui";
import { date, taskLabel } from "../lib/format";

export function DatasetGuidance() {
  return (
    <Card title="Good vs bad datasets" className="guidance">
      <div className="grid-2">
        <div>
          <h4 className="text-green">✓ Good</h4>
          <ul className="bullets small">
            <li>8+ cases, grown from real traffic and incidents</li>
            <li>15–60% negative examples (refuse, nothing matches, traps)</li>
            <li>Machine-checkable expectations: max_price, expected_city, expected_hotel_ids</li>
            <li>Reference answers where correctness matters</li>
            <li>Several categories and tags for slicing results</li>
          </ul>
        </div>
        <div>
          <h4 className="text-red">✕ Bad</h4>
          <ul className="bullets small">
            <li>A handful of happy-path cases</li>
            <li>Duplicated inputs that inflate one behavior</li>
            <li>Vague expectations like “a great hotel”</li>
            <li>No negatives: always answering confidently looks perfect</li>
            <li>Edited in place, so old results lose their meaning</li>
          </ul>
        </div>
      </div>
    </Card>
  );
}

function CreateDataset() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [taskType, setTaskType] = useState<TaskType>("recommendation");
  const create = useApiMutation({
    mutationFn: async () => {
      const created = await api.post<DatasetDetail>("/datasets", { name, description, task_type: taskType, cases: [] });
      // Let the API finish committing before the detail page reads the new dataset.
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      return created;
    },
    onSuccess: (d) => {
      toast.success(`Dataset “${d.name}” created. Add cases to create version 2.`);
      qc.setQueryData(keys.dataset(d.id, null), d);
      qc.invalidateQueries({ queryKey: keys.datasets });
      navigate(`/datasets/${d.id}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Card title="Create a dataset" subtitle="Start empty, then add cases in the editor. Every save creates a new immutable version.">
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} placeholder="e.g. Budget travellers · Lisbon" />
        </Field>
        <Field label="Description">
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
        </Field>
        <Field label="Task type">
          <select value={taskType} onChange={(e) => setTaskType(e.target.value as TaskType)}>
            <option value="recommendation">Recommendation</option>
            <option value="rag_qa">RAG Q&amp;A</option>
            <option value="agent">Agent</option>
          </select>
        </Field>
        <div>
          <button type="submit" className="button primary" disabled={create.isPending || !name.trim()}>
            {create.isPending ? "Creating…" : "+ Create dataset"}
          </button>
        </div>
      </form>
    </Card>
  );
}

export default function Datasets() {
  const datasets = useDatasets();
  return (
    <div className="stack-lg">
      <PageHeader
        eyebrow="Datasets"
        title="Evaluation datasets"
        subtitle="Versioned sets of test cases. Runs always record the exact dataset version they used, so results stay reproducible."
      />
      <div className="grid-2-1">
        <Card title="All datasets">
          {datasets.isError && <ErrorState error={datasets.error} retry={() => datasets.refetch()} />}
          {datasets.isLoading && <Skeleton lines={5} />}
          {datasets.data && datasets.data.length === 0 && <EmptyState title="No datasets yet" body="Create one with the form." />}
          {datasets.data && datasets.data.length > 0 && (
            <div className="table-wrap">
              <table className="table hover">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Task type</th>
                    <th className="num">Version</th>
                    <th className="num">Cases</th>
                    <th>
                      <MetricLabel id="quality_score">Quality</MetricLabel>
                    </th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {datasets.data.map((d) => (
                    <tr key={d.id} data-testid={`dataset-row-${d.id}`}>
                      <td>
                        <Link to={`/datasets/${d.id}`}>
                          <strong>{d.name}</strong>
                        </Link>
                        {d.is_seed && <Badge tone="gray" className="ml">seed</Badge>}
                        <div className="small muted truncate">{d.description}</div>
                      </td>
                      <td>{taskLabel(d.task_type)}</td>
                      <td className="num mono">v{d.current_version}</td>
                      <td className="num mono">{d.version.case_count}</td>
                      <td>
                        <QualityBadge score={d.quality_score} />
                      </td>
                      <td className="small muted">{date(d.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div className="stack-lg">
          <CreateDataset />
          <DatasetGuidance />
        </div>
      </div>
    </div>
  );
}
