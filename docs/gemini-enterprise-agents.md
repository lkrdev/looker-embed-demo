# Gemini Enterprise Agent Integration Guide

The Looker Embed Demo Portal lets customers install the portal's Looker Conversational Analytics agents into their own **Gemini Enterprise** (**GE**) applications through a self-service modal. Once connected, **GE** queries Looker on the visitor's behalf and enforces the active portal Brand and Language **Row-Level Security** (**RLS**) filters automatically.

* **Scope:** Backend registration endpoints, the stateless OAuth bridge, the **Agent-to-Agent** (**A2A**) proxy, Cloud Run hosting prerequisites, customer setup steps, and troubleshooting.
* **Non-Scope:** In-portal chat and agent demonstrations inside `/conversational-analytics` and `/agents`, which are covered in [Conversational Analytics Demo Script](../scripts/conversational_analytics_demo_script.md) and [Agents Hub Demo Script](../scripts/agents_demo_script.md).
* **Target Audience:** Portal operators deploying `looker-embed-demo` and customer administrators registering agents in **GE**.

---

## Architecture and Data Flow

The FastAPI backend ([`ge.py`](../backend/app/api/endpoints/ge.py)) bridges Discovery Engine, the React install dialog ([`GeminiEnterpriseModal.tsx`](../frontend/src/components/dialogs/GeminiEnterpriseModal/GeminiEnterpriseModal.tsx)), and Looker's A2A endpoints:

```mermaid
sequenceDiagram
    actor User as Portal Visitor / Admin
    participant UI as GeminiEnterpriseModal
    participant API as Portal Backend (/api/ge/*)
    participant DE as Discovery Engine (GE)
    participant Looker as Looker API (/api/4.0)

    Note over User,DE: Installation Phase
    UI->>API: GET /api/ge/agent-info
    API->>Looker: Fetch primary agent + discover BQ Graph agent
    API-->>UI: Agents list + installer service account email
    User->>UI: Click Install Agent (project, region, engine_id, agent_id)
    UI->>API: POST /api/ge/install
    API->>DE: Create or patch Authorization (serverSideOauth2, PKCE S256)
    API->>DE: Register A2A Agent (INTERNAL_HTTP+JSON + Agent Card)
    API-->>UI: Installed agent confirmation

    Note over User,Looker: Authorization and Query Phase
    User->>DE: Click Connect in Gemini Enterprise
    DE->>API: GET /api/ge/oauth/authorize
    User->>API: POST /api/ge/oauth/authorize (cookie: looker-external-user-id)
    API->>Looker: Upgrade visitor to gemini role if needed
    API-->>DE: 302 redirect with sealed auth code
    DE->>API: POST /api/ge/oauth/token (PKCE verifier + HMAC client_secret)
    API->>Looker: Mint user OAuth token for resolved looker_user_id
    API-->>DE: Looker access_token + sealed refresh_token
    DE->>API: POST /api/ge/a2a/agents/{id}/chat/v1/message:stream?alt=sse
    API->>Looker: Forward stream + ?alt=sse + A2A-Extensions + Bearer token
    Looker-->>API: A2UI charts and governed SQL results (SSE)
    API-->>DE: Stream response to Gemini Enterprise
```

### Core Backend Components

The `/api/ge` router separates agent discovery, OAuth identity binding, and A2A message proxying into four stages:

1. **Agent Discovery (`GET /api/ge/agent-info`):** The endpoint fetches metadata and Golden Queries for `VITE_CHAT_AGENT_ID`, caches them for 300 seconds, and discovers any BigQuery Property Graph agent matching `BQ_GRAPH_AGENT_ID` or the configured graph explores. It also resolves the portal service account email so the UI displays the exact principal to grant access.
2. **Self-Service Registration (`POST /api/ge/install`):** The installer creates or updates a Discovery Engine `v1alpha` `Authorization` resource configured with `serverSideOauth2`, `PKCE` (`S256`), and the `cors_api` scope. It then registers an A2A agent card declaring `protocolVersion` `"0.3.0"`, `preferredTransport` `"INTERNAL_HTTP+JSON"`, the portal's `/api/ge/a2a/agents/{agent_id}/chat` URL, and three extensions (**Agent-to-UI** [**A2UI**] `v0.8`, `client-id/v1`, and `authorizations/v1`).
3. **Stateless OAuth Bridge (`GET` and `POST /api/ge/oauth/authorize`, `POST /api/ge/oauth/token`):** The authorize form binds the browser's `looker-external-user-id` cookie into a short-lived authorization code sealed with `ENCRYPTION_KEY`. If the active profile lacks `chat_with_agent`, the handler upgrades that visitor to the `gemini` role via Looker cookieless auth. When **GE** exchanges the code or refresh token with `POST /api/ge/oauth/token`, the backend verifies the HMAC-derived `client_secret` and mints a live Looker `access_token` via `login_user`.
4. **Live RLS and A2A Proxy (`POST /api/ge/a2a/agents/{agent_id}/chat/v1/{stream_action:path}`):** Because **GE** mints tokens for the portal's `external_user_id`, switching Brand or Language inside the portal updates Looker's user attributes immediately without re-authorizing **GE**. The proxy forwards the Looker Bearer token, all query parameters (including `?alt=sse`), and `A2A-Extensions`, `X-A2A-Extensions`, and `A2A-Version` headers to Looker.

NOTE: [`ensure_external_user_id_middleware`](../backend/app/middleware.py) intentionally bypasses `GET /api/ge/oauth/authorize` so the OAuth popup never generates or overwrites a visitor's existing portal cookie before form submission. When Looker returns HTTP `403` or `404`, `_proxy_looker_a2a` verifies whether the user tier was downgraded to Simple Embed User and streams a Markdown upgrade instruction back into **GE**.

---

## Portal Hosting and Deployment Prerequisites

Operators must deploy the portal behind a custom non-`.run.app` domain and configure stable encryption and installer credentials before customers register agents.

### Custom Non-`.run.app` Domain Requirement

CAUTION: Do not register an agent whose `AgentCard.url` ends in `.run.app`. Place the Cloud Run service behind a Google Cloud Global External Application Load Balancer with a custom domain.

When an `AgentCard.url` ends in `.run.app`, **GE** detects a Cloud Run target in `is_cloud_run_url()` and attaches two headers on outbound A2A calls:

* `Sec-Authenticated-Request-Headers`, encrypted with **Google Frontend** (**GFE**) AEAD associated data bound to the exact `host + path` of `card.url` (`/api/ge/a2a/agents/{agent_id}/chat`).
* `X-Serverless-Inbound-Project-Number`, sent in plaintext with the customer's **GE** project number.

Because `INTERNAL_HTTP+JSON` uses the A2A REST transport, **GE** appends `/v1/message:stream` to `card.url` on the wire. **GFE** attempts AEAD decryption against `/api/ge/a2a/agents/{agent_id}/chat/v1/message:stream`, rejects the header mismatch, and strips the internal network header. Cloud Run's Routing Decision Service then rejects the orphaned plaintext `X-Serverless-Inbound-Project-Number` header at the edge with an HTML `404 Page not found` response before the request reaches FastAPI (`REMOTE_AGENT_FAILURE`).

Follow these rules when setting up the load balancer:

1. Create a Google Cloud Global External Application Load Balancer backed by a Serverless **Network Endpoint Group** (**NEG**) pointing to the portal Cloud Run service.
2. Do not pass `--timeout` when creating the Serverless **NEG** backend service, because Compute Engine rejects `--timeout` on Serverless **NEG** backends and assigns a fixed 60-minute timeout automatically.
3. Attach a Google-managed SSL certificate for a custom hostname (for example, `embed.lkr.dev`) and point a DNS-only (unproxied) `A` record at the load balancer IP address.
4. Access the portal through the custom domain when running installations, or set `PUBLIC_BASE_URL` so `_resolve_public_origin` always writes the custom domain into `jsonAgentCard` and `serverSideOauth2`.

### Environment Variables

Configure the following environment variables in `.env` or Cloud Run before deploying the portal:

| Variable | Required | Purpose and Behavior |
| :--- | :--- | :--- |
| `ENCRYPTION_KEY` | Yes | Signs OAuth authorization codes, sealed refresh tokens, and the HMAC `client_secret`. Keep this value unchanged across deployments or existing **GE** connections will fail token refresh. |
| `LOOKERSDK_BASE_URL` | Yes | Base URL of the backing Looker instance used for upstream A2A requests and OAuth token minting. |
| `LOOKERSDK_CLIENT_ID` | Yes | Looker API credentials used for cookieless embed provisioning, `login_user`, and metadata lookups. |
| `LOOKERSDK_CLIENT_SECRET` | Yes | Looker API secret paired with `LOOKERSDK_CLIENT_ID`. |
| `VITE_CHAT_AGENT_ID` | No | Primary Looker Conversational Analytics agent ID. Defaults to `ea1262d262ab43b1a9bb23152f25c236`. |
| `BQ_GRAPH_AGENT_ID` | No | Explicit Looker BigQuery Graph agent ID. If unset, `GET /api/ge/agent-info` auto-discovers any agent referencing the BigQuery Graph explores. |
| `PUBLIC_BASE_URL` | No | Canonical public origin (for example, `https://embed.lkr.dev`) for OAuth and A2A URLs. Falls back to `VITE_PUBLIC_BASE_URL` or request `X-Forwarded-Host` and `X-Forwarded-Proto`. |
| `LOOKER_GE_SA_EMAIL` | No | Service account email shown in the modal. Checks `VITE_LOOKER_GE_SA_EMAIL`, `GE_INSTALLER_SA_EMAIL`, and the Cloud Run metadata server (`default/email`) when running on Cloud Run. |

---

## Customer Self-Service Installation Steps

Customer administrators complete three steps in the portal's **Install in Gemini Enterprise** dialog, then connect their session inside **GE**.

### 1. Grant IAM Access to the Portal Service Account

1. Open Google Cloud Console and select the target **GE** project.
2. Navigate to **IAM & Admin → IAM**.
3. Click **Grant Access**.
4. Copy the service account email displayed in Step 1 of the **Install in Gemini Enterprise** dialog and paste it into **New principals**.
5. Assign the **Discovery Engine Admin** (`roles/discoveryengine.admin`) role, then click **Save**.

### 2. Assign a Gemini Enterprise License

1. Open **Gemini Enterprise** in Google Cloud Console for the same project.
2. Navigate to **Manage Users** under **Settings / Licenses**.
3. Verify that **Assign licenses automatically** is enabled, or click **Add Users** and assign a user license to the same portal service account.

NOTE: **GE** requires the registering service account to hold a user seat before Discovery Engine permits `POST .../assistants/default_assistant/agents`.

### 3. Register the Agent from the Portal

1. Open the portal using its custom non-`.run.app` URL and open **Install in Gemini Enterprise**.
2. Advance to **Step 3 (Install)**.
3. If multiple Looker agents appear, select the **Looker Agent** you want to install (`Ecomm Data Agent` or `BigQuery Graph Analytics`).
4. Enter your **GCP Project ID**, select the **GE** **Region** (`global`, `us`, or `eu`), and enter your **Gemini Enterprise App / Engine ID**.
5. Click **Install Agent** and wait for the confirmation banner.

### 4. Connect and Verify Live Brand Filtering

1. Open your **GE** web application and select the newly registered Looker agent.
2. Click **Connect**.
3. On the **Connect Your Portal Session** page, review your active **Portal Brand** and **Portal Language**, then click **Connect to Gemini Enterprise**.
4. Send a test prompt in **GE**, such as `"Which brand am I currently viewing, and what are my top 5 best-selling products and total revenue?"`.
5. To verify live **RLS**, switch the active Brand in the portal sidebar and repeat the prompt in **GE** without reconnecting.

---

## Troubleshooting

Use this table to diagnose installation and runtime failures reported by the portal or **GE**:

| Symptom or Error | Root Cause | Resolution |
| :--- | :--- | :--- |
| `404 NOT_FOUND (REMOTE_AGENT_FAILURE)` with HTML `Error: Page not found` | Agent was registered with a `*.run.app` `card.url`, causing **GFE** AEAD verification failure on `/v1/message:stream` and edge rejection of `X-Serverless-Inbound-Project-Number`. | Serve the portal through a Global External Application Load Balancer with a non-`.run.app` domain, delete the old **GE** agent, and reinstall from the custom domain. |
| `401 Google Workspace domain policy blocked your local gcloud user token` | Customer clicked **Install Agent** from `localhost`, where Workspace policy rejects local user ADC credentials. | Run **Install Agent** from the deployed Cloud Run app, or grant Service Account Token Creator on the installer service account. |
| `403 Permission denied on GCP project` | Portal service account lacks `roles/discoveryengine.admin` on the customer project. | Grant **Discovery Engine Admin** (`roles/discoveryengine.admin`) to the service account shown in Step 1. |
| `400 Gemini Enterprise rejected agent registration` | Portal service account lacks a user seat in **GE**. | Enable **Assign licenses automatically** or assign a license to the service account in **Gemini Enterprise → Manage Users**. |
| `404 Gemini Enterprise app was not found` | Project ID, **Region** (`global`, `us`, `eu`), or App / Engine ID does not match the **GE** instance. | Verify the project ID, location, and engine ID in Google Cloud Console and retry installation. |
| `Gemini in Looker Permission Required` message inside **GE** chat | Portal visitor switched to **Simple Embed User**, removing `gemini_in_looker` and `chat_with_agent`. | Open **Settings → User Type** in the portal, select **Gemini Embed User** or **Advanced Embed User**, and resend the prompt. |
| **GE** OAuth token refresh fails after redeploy | `ENCRYPTION_KEY` changed between deployments, invalidating sealed refresh tokens and HMAC secrets. | Restore the original `ENCRYPTION_KEY` or ask users to reconnect their agent in **GE**. |
