from unittest.mock import MagicMock, patch
from app.services.looker import LookerService


def test_get_looker_user_id_fallback():
    looker_svc = LookerService()
    mock_sdk = MagicMock()
    looker_svc._sdk = mock_sdk

    # Setup mock to raise an exception on first call (user not found), then return a valid user on second call
    mock_user = MagicMock()
    mock_user.id = 999

    mock_sdk.user_for_credential.side_effect = [Exception("Not found"), mock_user]

    user_id = looker_svc.get_looker_user_id_by_external_id("ext123")
    
    # Before our fix, user_id will be None because it doesn't fall back to provisioning
    assert user_id == "999"
    assert mock_sdk.acquire_embed_cookieless_session.called


def test_global_sdk_reuse():
    # Ensure global SDK is clean before test
    if hasattr(LookerService, "reset_global_sdk"):
        LookerService.reset_global_sdk()

    with patch("app.services.looker.looker_sdk.init40") as mock_init:
        mock_init.return_value = MagicMock()

        svc1 = LookerService()
        sdk1 = svc1.sdk

        svc2 = LookerService()
        sdk2 = svc2.sdk

        # Both instances should share the exact same SDK instance
        assert sdk1 is sdk2
        # init40 should have been called only once
        mock_init.assert_called_once()

    # Clean up after test
    if hasattr(LookerService, "reset_global_sdk"):
        LookerService.reset_global_sdk()


def test_external_group_id_required_and_trimmed():
    import pytest
    from pydantic import ValidationError
    from app.models import CookielessAcquireRequest, LookerLoginRequest, LookerUser

    assert LookerLoginRequest(brand="  Levi's  ").brand == "Levi's"
    assert CookielessAcquireRequest(external_group_id="  Calvin Klein  ").external_group_id == "Calvin Klein"
    assert LookerUser(looker_user_id="1", external_group_id="Allegra K").external_group_id == "Allegra K"

    with pytest.raises(ValidationError):
        LookerUser.model_validate({"looker_user_id": "1"})
    with pytest.raises(ValidationError):
        LookerUser(looker_user_id="1", external_group_id="   ")
    with pytest.raises(ValidationError):
        LookerLoginRequest(brand="   ")


def test_acquire_and_provision_pass_external_group_id():
    looker_svc = LookerService()
    mock_sdk = MagicMock()
    looker_svc._sdk = mock_sdk

    looker_svc.provision_embed_user(
        external_user_id="ext123",
        permissions=["access_data"],
        user_agent="TestAgent/1.0",
        external_group_id="Calvin Klein",
    )
    provision_cfg = mock_sdk.acquire_embed_cookieless_session.call_args.args[0]
    assert provision_cfg.external_group_id == "Calvin Klein"
    assert provision_cfg.group_ids == ["8"]

    mock_sdk.reset_mock()
    looker_svc.acquire_cookieless_session(
        external_user_id="ext123",
        first_name="Embedded",
        last_name="User",
        session_length=3600,
        force_logout_login=False,
        permissions=["access_data"],
        models=["embed_demo"],
        user_attributes={"brand": "Levi's", "locale": "en"},
        session_reference_token=None,
        user_agent="TestAgent/1.0",
        group_ids=["8"],
        external_group_id="Levi's",
    )
    acquire_cfg = mock_sdk.acquire_embed_cookieless_session.call_args.args[0]
    assert acquire_cfg.external_group_id == "Levi's"
    assert acquire_cfg.group_ids == ["8"]
