"""Initial AI Evals Lab schema.

Revision ID: 0001_initial
Revises:
Create Date: 2026-11-28
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from evals_lab.db.base import JSONType, UTCDateTime

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def _ts(name: str, nullable: bool = False) -> sa.Column:
    return sa.Column(name, UTCDateTime(), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        "datasets",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("task_type", sa.String(32), nullable=False),
        sa.Column("current_version", sa.Integer(), nullable=False),
        sa.Column("is_seed", sa.Boolean(), nullable=False),
        _ts("created_at"),
        _ts("updated_at"),
    )
    op.create_table(
        "dataset_versions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("dataset_id", sa.String(64), sa.ForeignKey("datasets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("cases", JSONType, nullable=False),
        sa.Column("change_note", sa.Text(), nullable=False),
        sa.Column("content_hash", sa.String(64), nullable=False),
        _ts("created_at"),
        sa.UniqueConstraint("dataset_id", "version", name="uq_dataset_version"),
    )
    op.create_index("ix_dataset_versions_dataset_id", "dataset_versions", ["dataset_id"])
    op.create_table(
        "system_versions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("prompt_version", sa.String(64), nullable=False),
        sa.Column("prompt_template", sa.Text(), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("behavior", JSONType, nullable=False),
        sa.Column("is_seed", sa.Boolean(), nullable=False),
        _ts("created_at"),
    )
    op.create_table(
        "evaluator_configs",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("task_type", sa.String(32), nullable=False),
        sa.Column("current_version", sa.Integer(), nullable=False),
        sa.Column("is_seed", sa.Boolean(), nullable=False),
        _ts("created_at"),
        _ts("updated_at"),
    )
    op.create_table(
        "evaluator_config_versions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("config_id", sa.String(64), sa.ForeignKey("evaluator_configs.id", ondelete="CASCADE"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("evaluators", JSONType, nullable=False),
        sa.Column("judge", JSONType, nullable=False),
        sa.Column("change_note", sa.Text(), nullable=False),
        sa.Column("content_hash", sa.String(64), nullable=False),
        _ts("created_at"),
        sa.UniqueConstraint("config_id", "version", name="uq_evaluator_config_version"),
    )
    op.create_index("ix_evaluator_config_versions_config_id", "evaluator_config_versions", ["config_id"])
    op.create_table(
        "runs",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("idempotency_key", sa.String(200), nullable=True, unique=True),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("label", sa.String(200), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("system_version_id", sa.String(64), sa.ForeignKey("system_versions.id"), nullable=False),
        sa.Column("dataset_version_id", sa.String(64), sa.ForeignKey("dataset_versions.id"), nullable=False),
        sa.Column("evaluator_config_version_id", sa.String(64), sa.ForeignKey("evaluator_config_versions.id"), nullable=False),
        sa.Column("failure_mode", sa.String(32), nullable=False),
        sa.Column("snapshot", JSONType, nullable=False),
        sa.Column("metrics", JSONType, nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("cancel_requested", sa.Boolean(), nullable=False),
        sa.Column("total_cases", sa.Integer(), nullable=False),
        sa.Column("completed_cases", sa.Integer(), nullable=False),
        _ts("created_at"),
        _ts("started_at", True),
        _ts("finished_at", True),
        sa.Column("duration_ms", sa.Float(), nullable=True),
        sa.Column("cost_usd", sa.Float(), nullable=False),
        sa.Column("tokens", sa.Integer(), nullable=False),
    )
    op.create_index("ix_runs_status", "runs", ["status"])
    op.create_index("ix_runs_created_at", "runs", ["created_at"])
    op.create_table(
        "run_case_results",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("run_id", sa.String(64), sa.ForeignKey("runs.id", ondelete="CASCADE"), nullable=False),
        sa.Column("case_id", sa.String(64), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("passed", sa.Boolean(), nullable=True),
        sa.Column("score", sa.Float(), nullable=True),
        sa.Column("output", JSONType, nullable=False),
        sa.Column("outcomes", JSONType, nullable=False),
        sa.Column("trace", JSONType, nullable=False),
        sa.Column("latency_ms", sa.Float(), nullable=False),
        sa.Column("cost_usd", sa.Float(), nullable=False),
        sa.Column("tokens", sa.Integer(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        _ts("created_at"),
        sa.UniqueConstraint("run_id", "case_id", name="uq_run_case"),
    )
    op.create_index("ix_run_case_results_run_id", "run_case_results", ["run_id"])
    op.create_table(
        "jobs",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("payload", JSONType, nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("max_attempts", sa.Integer(), nullable=False),
        _ts("run_after"),
        sa.Column("locked_by", sa.String(80), nullable=True),
        _ts("locked_at", True),
        sa.Column("last_error", sa.Text(), nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
    )
    op.create_index("ix_jobs_claim", "jobs", ["status", "run_after"])
    op.create_table(
        "comparisons",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("baseline_run_id", sa.String(64), sa.ForeignKey("runs.id"), nullable=False),
        sa.Column("candidate_run_id", sa.String(64), sa.ForeignKey("runs.id"), nullable=False),
        sa.Column("label", sa.String(200), nullable=False),
        _ts("created_at"),
    )
    op.create_table(
        "production_traces",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("batch_id", sa.String(64), nullable=False),
        sa.Column("scenario", sa.String(32), nullable=False),
        _ts("occurred_at"),
        sa.Column("system_version_id", sa.String(64), nullable=False),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("input", sa.Text(), nullable=False),
        sa.Column("output", JSONType, nullable=False),
        sa.Column("trace", JSONType, nullable=False),
        sa.Column("latency_ms", sa.Float(), nullable=False),
        sa.Column("cost_usd", sa.Float(), nullable=False),
        sa.Column("tokens", sa.Integer(), nullable=False),
        sa.Column("sampled", sa.Boolean(), nullable=False),
        sa.Column("online_eval", JSONType, nullable=False),
        sa.Column("passed", sa.Boolean(), nullable=True),
        sa.Column("score", sa.Float(), nullable=True),
        sa.Column("hallucinated", sa.Boolean(), nullable=True),
        sa.Column("feedback", sa.String(8), nullable=True),
        sa.Column("feedback_comment", sa.Text(), nullable=True),
        sa.Column("promoted_dataset_id", sa.String(64), nullable=True),
        sa.Column("promoted_case_id", sa.String(64), nullable=True),
    )
    op.create_index("ix_production_traces_batch_id", "production_traces", ["batch_id"])
    op.create_index("ix_production_traces_occurred_at", "production_traces", ["occurred_at"])
    op.create_table(
        "audit_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        _ts("occurred_at"),
        sa.Column("actor", sa.String(80), nullable=False),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("entity_type", sa.String(40), nullable=False),
        sa.Column("entity_id", sa.String(64), nullable=False),
        sa.Column("details", JSONType, nullable=False),
        sa.Column("request_id", sa.String(64), nullable=True),
    )
    op.create_index("ix_audit_events_occurred_at", "audit_events", ["occurred_at"])
    op.create_index("ix_audit_events_action", "audit_events", ["action"])
    op.create_index("ix_audit_events_entity_id", "audit_events", ["entity_id"])
    op.create_table(
        "learning_progress",
        sa.Column("user_id", sa.String(64), primary_key=True),
        sa.Column("module_id", sa.Integer(), primary_key=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        _ts("completed_at", True),
        _ts("last_checked_at", True),
        sa.Column("details", JSONType, nullable=False),
    )
    op.create_table(
        "learning_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(64), nullable=False),
        sa.Column("data", JSONType, nullable=False),
        _ts("occurred_at"),
    )
    op.create_index("ix_learning_events_user_id", "learning_events", ["user_id"])
    op.create_index("ix_learning_events_kind", "learning_events", ["kind"])


def downgrade() -> None:
    for table in [
        "learning_events",
        "learning_progress",
        "audit_events",
        "production_traces",
        "comparisons",
        "jobs",
        "run_case_results",
        "runs",
        "evaluator_config_versions",
        "evaluator_configs",
        "system_versions",
        "dataset_versions",
        "datasets",
    ]:
        op.drop_table(table)
