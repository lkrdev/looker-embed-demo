from app.api.endpoints.agents import (
    create_schema_progress_substitute,
    extract_json_objects_from_buffer,
    is_verbose_schema_message,
)


def test_is_verbose_schema_message():
    # Regular thought or final response should return False
    normal_msg = {
        "id": "1",
        "type": "system",
        "system_message": {
            "text": {"parts": ["Hello world"], "textType": "FINAL_RESPONSE"}
        },
    }
    assert is_verbose_schema_message(normal_msg) is False

    # Message containing exploreUrl / fields schema dump should return True
    schema_msg = {
        "id": "2",
        "type": "system",
        "system_message": {
            "data": {
                "exploreUrl": "https://example.com/explore/123",
                "fields": ["order_items.id", "order_items.sale_price"],
            }
        },
    }
    assert is_verbose_schema_message(schema_msg) is True


def test_create_schema_progress_substitute():
    schema_msg = {"id": "msg_schema_1", "type": "system"}
    substitute = create_schema_progress_substitute(schema_msg)

    assert substitute["id"] == "msg_schema_1"
    assert substitute["type"] == "system"
    assert "Analyzing Explore schema" in substitute["systemMessage"]["text"]["parts"][0]


def test_extract_json_objects_from_buffer():
    raw_buffer = 'data: {"id": 1}\n\n{"id": 2, "nested": {"foo": "bar"}}\n{"incomplete":'
    blocks, remaining = extract_json_objects_from_buffer(raw_buffer)

    assert len(blocks) == 2
    assert blocks[0] == {"id": 1}
    assert blocks[1] == {"id": 2, "nested": {"foo": "bar"}}
    assert remaining == '{"incomplete":'


def test_proxy_agents_chat_raw_flag():
    import json
    from unittest.mock import patch
    import httpx
    from fastapi.testclient import TestClient
    from main import app

    raw_block = {
        "id": "s1",
        "type": "system",
        "systemMessage": {
            "data": {
                "exploreUrl": "https://example.com/explore/1",
                "fields": ["a"],
            }
        },
    }

    def fake_handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/api/4.0/conversational_analytics/chat"):
            return httpx.Response(200, text=json.dumps(raw_block))
        return httpx.Response(500, text=req.url.path)

    mock_transport = httpx.MockTransport(fake_handler)
    orig_client = httpx.AsyncClient

    with patch(
        "app.api.endpoints.agents.httpx.AsyncClient",
        side_effect=lambda **kw: orig_client(transport=mock_transport, **kw),
    ):
        client = TestClient(app)

        res_sub = client.post(
            "/api/agents/chat",
            headers={"Authorization": "Bearer tok"},
            json={"conversation_id": "c1", "user_message": "hi"},
        )
        assert res_sub.status_code == 200, res_sub.text
        sub_blocks = [
            json.loads(line[5:].strip())
            for line in res_sub.text.splitlines()
            if line.startswith("data:")
        ]
        assert len(sub_blocks) == 1
        assert "Analyzing Explore schema" in sub_blocks[0]["systemMessage"]["text"]["parts"][0]

        res_raw = client.post(
            "/api/agents/chat?raw=true",
            headers={"Authorization": "Bearer tok"},
            json={"conversation_id": "c1", "user_message": "hi"},
        )
        assert res_raw.status_code == 200, res_raw.text
        raw_blocks = [
            json.loads(line[5:].strip())
            for line in res_raw.text.splitlines()
            if line.startswith("data:")
        ]
        assert len(raw_blocks) == 1
        assert raw_blocks[0]["systemMessage"]["data"]["exploreUrl"] == "https://example.com/explore/1"
