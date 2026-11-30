from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import pytest

from agent_harness.adapters.postgres import PostgresStore
from agent_harness.adapters.security_postgres import SecurityRepository
from agent_harness.domain import Agent, HarnessError
from test_api import api as api
from test_security import oidc as oidc, signing_key as signing_key


async def test_console_serves_local_assets_without_authentication(
    api: tuple[httpx.AsyncClient, Agent, PostgresStore],
) -> None:
    client, _, _ = api
    client.headers.pop("authorization")
    response = await client.get("/console/")
    assert response.status_code == 200
    assert '<html lang="pt-BR">' in response.text
    assert "./app.js" in response.text
    assert "script-src 'self'" in response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["referrer-policy"] == "no-referrer"
    for path in ("app.js", "client.js", "styles.css", "icon.svg"):
        asset = await client.get("/console/" + path)
        assert asset.status_code == 200
        assert asset.headers["x-content-type-options"] == "nosniff"
    assert (await client.get("/console/%2e%2e/security.py")).status_code == 404
    assert (await client.get("/v1/me")).status_code == 401


async def test_console_context_uses_server_permissions_and_catalog(
    api: tuple[httpx.AsyncClient, Agent, PostgresStore],
) -> None:
    client, agent, _ = api
    response = await client.get("/v1/me")
    assert response.status_code == 200
    data = response.json()
    assert UUID(data["tenant_id"]) == agent.tenant_id
    assert data["role"] == "admin"
    assert "agent:write" in data["permissions"]
    assert data["allowed_agents"] == [str(agent.id)]
    assert data["allowed_tools"] == ["add_integers_v1"]
    assert data["models"] == {"primary": agent.selection.model_dump(mode="json")}
    assert data["limits"]["max_steps"] >= 1
    assert "authorization" not in data and "token" not in data
    assert response.headers["cache-control"] == "no-store"


async def test_console_context_rechecks_membership_on_each_request(
    api: tuple[httpx.AsyncClient, Agent, PostgresStore], monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = api
    assert (await client.get("/v1/me")).status_code == 200
    monkeypatch.setattr(SecurityRepository, "access", AsyncMock(side_effect=HarnessError("forbidden", "Revoked.")))
    assert (await client.get("/v1/me")).status_code == 403
