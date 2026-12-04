from fastapi.testclient import TestClient
from main import app

client = TestClient(app)


def test_docs_endpoint():
    response = client.get("/api/docs")
    assert response.status_code == 200


def test_robots_txt_endpoint():
    response = client.get("/robots.txt")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/plain")
    assert response.text == "User-agent: *\nDisallow: /\n"


def test_env_js_endpoint():
    response = client.get("/env.js")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/javascript")
    assert "window.vite =" in response.text


def test_agent_info_skips_external_user_cookie():
    from unittest.mock import MagicMock
    from app.api.deps import get_looker_service
    from app.api.endpoints.ge import _agent_info_cache
    from app.core.cookies import COOKIE_EXTERNAL_USER_ID

    _agent_info_cache.clear()
    mock_svc = MagicMock()
    mock_svc.get_agent_metadata.return_value = {
        "id": "ea126",
        "name": "Ecomm Data Agent",
        "golden_queries": [],
    }
    mock_svc.search_agents.return_value = []

    app.dependency_overrides[get_looker_service] = lambda: mock_svc
    try:
        fresh_client = TestClient(app)
        response = fresh_client.get("/api/ge/agent-info")
        assert response.status_code == 200
        assert COOKIE_EXTERNAL_USER_ID not in response.cookies
    finally:
        app.dependency_overrides.pop(get_looker_service, None)
        _agent_info_cache.clear()


def test_access_token_heals_mismatched_looker_user_cookie():
    import time
    from unittest.mock import MagicMock, patch
    from app.api.deps import get_looker_service
    from app.core.config import settings
    from app.core.cookies import (
        COOKIE_ACCESS_TOKEN,
        COOKIE_EXTERNAL_USER_ID,
        COOKIE_LOOKER_USER,
    )
    from app.core.security import decrypt_token, encrypt_token
    from app.models import ROLE_PERMISSIONS, CachedAccessToken, LookerUser

    stale_user = LookerUser(
        looker_user_id="108244",
        role_id="explorer",
        permissions=ROLE_PERMISSIONS["explorer"],
    )
    stale_cookie = encrypt_token(stale_user.model_dump_json(), settings.ENCRYPTION_KEY)
    stale_token = CachedAccessToken(
        access_token="stale_tok_108244",
        expires_in=3600,
        expires_on=int(time.time()) + 3600,
        looker_user_id="108244",
    ).model_dump_json()

    mock_svc = MagicMock()
    tok_obj = MagicMock()
    tok_obj.access_token = "tok_108245"
    tok_obj.token_type = "Bearer"
    tok_obj.expires_in = 3600
    mock_svc.login_user.return_value = tok_obj

    app.dependency_overrides[get_looker_service] = lambda: mock_svc
    try:
        with patch(
            "app.middleware.looker_service.get_looker_user_id_by_external_id",
            return_value="108245",
        ):
            fresh_client = TestClient(app)
            fresh_client.cookies.set(COOKIE_EXTERNAL_USER_ID, "4TYPISoMDYGi")
            fresh_client.cookies.set(COOKIE_LOOKER_USER, stale_cookie)
            fresh_client.cookies.set(COOKIE_ACCESS_TOKEN, stale_token)

            response = fresh_client.post("/api/looker/access-token")
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["access_token"]["access_token"] == "tok_108245"
            assert body["access_token"]["looker_user_id"] == "108245"
            mock_svc.login_user.assert_called_once_with("108245")

            assert COOKIE_LOOKER_USER in response.cookies
            healed = LookerUser.model_validate_json(
                decrypt_token(response.cookies[COOKIE_LOOKER_USER], settings.ENCRYPTION_KEY)
            )
            assert healed.looker_user_id == "108245"
            assert healed.external_user_id == "4TYPISoMDYGi"
    finally:
        app.dependency_overrides.pop(get_looker_service, None)


def test_resolve_looker_user_context_returns_none_when_mismatch_unresolvable():
    from unittest.mock import MagicMock, patch
    from app.core.config import settings
    from app.core.cookies import COOKIE_LOOKER_USER
    from app.core.security import encrypt_token
    from app.middleware import resolve_looker_user_context
    from app.models import ROLE_PERMISSIONS, LookerUser

    stale_user = LookerUser(
        looker_user_id="108244",
        external_user_id="old_ext",
        role_id="explorer",
        permissions=ROLE_PERMISSIONS["explorer"],
    )
    stale_cookie = encrypt_token(stale_user.model_dump_json(), settings.ENCRYPTION_KEY)

    req = MagicMock()
    req.state.external_user_id = "new_ext"
    req.cookies = {COOKIE_LOOKER_USER: stale_cookie}

    with patch(
        "app.middleware.looker_service.get_looker_user_id_by_external_id",
        return_value=None,
    ):
        assert resolve_looker_user_context(req) is None
