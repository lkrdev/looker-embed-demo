import base64
import json
import logging
from typing import Optional
from fastapi import Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from app.core.cookies import (
    COOKIE_EMBED_TOKENS,
    COOKIE_EXTERNAL_USER_ID,
    COOKIE_LOOKER_USER,
    COOKIE_MAX_AGE_5_YEARS,
    clear_session_cookies,
    get_looker_user_from_cookie,
    set_looker_user_cookie,
)
from app.models import DEFAULT_LOOKER_BRAND, LookerUser
from app.services.looker import LookerService
from utils import generate_external_user_id

logger = logging.getLogger(__name__)
looker_service = LookerService()


def get_looker_user_id_from_cookie(request: Request) -> Optional[str]:
    """
    Attempts to resolve the Looker user ID from active cookieless embed authentication token credentials.
    """
    embed_tokens_cookie = request.cookies.get(COOKIE_EMBED_TOKENS)
    if embed_tokens_cookie:
        try:
            tokens = json.loads(embed_tokens_cookie)
            auth_token = tokens.get("authentication_token")
            if auth_token and "." in auth_token:
                payload_b64 = auth_token.split(".")[1]
                # Pad base64 payload properly
                payload_b64 += "=" * ((4 - len(payload_b64) % 4) % 4)
                payload = json.loads(base64.urlsafe_b64decode(payload_b64).decode())
                user_id_val = payload.get("credentials", {}).get("user_id")
                if user_id_val:
                    return str(user_id_val)
        except Exception as e:
            logger.warning(f"Failed parsing authentication token: {e}")
    return None


def resolve_looker_user_context(
    request: Request, cookie_user: Optional[LookerUser] = None
) -> Optional[LookerUser]:
    """Resolves the LookerUser configuration from cookies or fallbacks."""
    external_user_id = getattr(request.state, "external_user_id", None)

    # 1. Try resolving from custom configuration cookie
    looker_user = cookie_user if cookie_user is not None else get_looker_user_from_cookie(request)
    if looker_user:
        if external_user_id and looker_user.external_user_id != external_user_id:
            resolved_id = looker_service.get_looker_user_id_by_external_id(
                external_user_id
            )
            if resolved_id:
                return looker_user.model_copy(
                    update={
                        "looker_user_id": resolved_id,
                        "external_user_id": external_user_id,
                    }
                )
            return None
        return looker_user

    # 2. Fall back to resolving raw user ID from tokens or lookup
    looker_user_id = get_looker_user_id_from_cookie(request)
    if not looker_user_id and external_user_id:
        looker_user_id = looker_service.get_looker_user_id_by_external_id(
            external_user_id
        )

    if looker_user_id:
        return LookerUser(
            looker_user_id=looker_user_id,
            external_user_id=external_user_id,
            external_group_id=DEFAULT_LOOKER_BRAND,
        )

    return None


async def ensure_external_user_id_middleware(request: Request, call_next):
    """
    Middleware ensuring the end user has a 'looker-external-user-id' cookie.
    If not present, generates a 12-character alphanumeric ID (a-zA-Z0-9).
    """
    path = request.url.path
    if (
        path == "/api/version"
        or path.startswith("/assets")
        or path.startswith("/api/docs")
        or path.startswith("/api/openapi.json")
        or path.startswith("/api/redoc")
        or path.startswith("/api/ge/a2a")
        or path == "/api/ge/agent-info"
        or path == "/api/ge/oauth/token"
        or (path == "/api/ge/oauth/authorize" and request.method == "GET")
    ):
        request.state.external_user_id = None
        request.state.looker_user = None
        request.state.looker_user_id = None
        return await call_next(request)

    external_user_id = request.cookies.get(COOKIE_EXTERNAL_USER_ID)
    set_cookie = False
    if not external_user_id:
        external_user_id = generate_external_user_id()
        set_cookie = True

    # Attach to request state for access in downstream routes
    request.state.external_user_id = external_user_id

    # Resolve LookerUser configuration from cookie; invalidate stale/incompatible session cookies
    # without touching looker-external-user-id so existing Looker users keep their content.
    raw_cookie_user = get_looker_user_from_cookie(request)
    stale_user_cookie = COOKIE_LOOKER_USER in request.cookies and raw_cookie_user is None
    if stale_user_cookie and path.startswith("/api/looker/") and path != "/api/looker/login":
        resp = JSONResponse(
            {"detail": "Session expired. Please log in again."},
            status_code=401,
        )
        clear_session_cookies(resp)
        return resp

    looker_user = (
        None
        if stale_user_cookie
        else await run_in_threadpool(resolve_looker_user_context, request, raw_cookie_user)
    )
    request.state.looker_user = looker_user
    request.state.looker_user_id = looker_user.looker_user_id if looker_user else None

    response: Response = await call_next(request)

    if set_cookie and isinstance(response, Response):
        response.set_cookie(
            key=COOKIE_EXTERNAL_USER_ID,
            value=external_user_id,
            httponly=True,
            secure=True,
            samesite="strict",
            max_age=COOKIE_MAX_AGE_5_YEARS,
        )

    if stale_user_cookie and isinstance(response, Response) and not any(
        h.lstrip().startswith(f"{COOKIE_LOOKER_USER}=")
        for h in response.headers.getlist("set-cookie")
    ):
        clear_session_cookies(response)

    if (
        raw_cookie_user is not None
        and looker_user is not None
        and (
            raw_cookie_user.external_user_id != looker_user.external_user_id
            or raw_cookie_user.looker_user_id != looker_user.looker_user_id
        )
        and isinstance(response, Response)
    ):
        existing_set_cookies = response.headers.getlist("set-cookie")
        if not any(
            header.lstrip().startswith(f"{COOKIE_LOOKER_USER}=")
            for header in existing_set_cookies
        ):
            set_looker_user_cookie(response, looker_user)

    return response
