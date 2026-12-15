# Embed groups and cross-organization report sharing

Multi-tenant Looker embed apps usually have two separate sharing problems. Every customer needs read-only access to the dashboards, Data Apps, and agents that you maintain centrally, while coworkers inside the same customer organization need a private place to save and share reports with each other. Looker handles these separately through `group_ids` and `external_group_id`.

This guide covers the differences between `group_ids` and `external_group_id`, what locally managed Looker groups can control, how `looker-embed-demo` passes the active brand as `external_group_id`, how to discover and move or copy reports into the organization folder through Looker API 4.0, and the platform limits to plan around. Initial Looker instance provisioning is handled by the setup runbooks, and Gemini Enterprise OAuth integration is covered in the [Gemini Enterprise agent integration guide](gemini-enterprise-agents.md).

## Architecture overview

In a multi-tenant portal, `group_ids` attaches visitors to vendor-managed content and settings inside Looker, while `external_group_id` carves out a per-organization folder for customer-created reports. Visitors from two different brands can read the same curated dashboards through `group_ids: ["8"]` while saving their own team reports into separate **Embed Groups** folders:

```mermaid
flowchart LR
    subgraph TenantA["Brand: Levi's (external_group_id: Levi's)"]
        U1["Visitor A (Levi's)"]
        U2["Visitor B (Levi's)"]
    end

    subgraph TenantB["Brand: Calvin Klein (external_group_id: Calvin Klein)"]
        U3["Visitor C (Calvin Klein)"]
    end

    subgraph Looker["Looker Instance"]
        G8["Local Group: Embed Demo Users (group_ids: ['8'])"]
        SF["Shared Folder (LOOKER_FOLDER_ID): Curated Dashboards & Data Apps (View)"]
        CA["Conversational Analytics Agents (View)"]

        EGA["Embed Shared Group Levi's → Embed Groups / Levi's (Edit)"]
        EGB["Embed Shared Group Calvin Klein → Embed Groups / Calvin Klein (Edit)"]
    end

    U1 --> G8
    U2 --> G8
    U3 --> G8
    G8 --> SF
    G8 --> CA

    U1 --> EGA
    U2 --> EGA
    U3 --> EGB
```

## Comparing `group_ids` and `external_group_id`

The choice comes down to who owns the resource and whether Looker needs to manage it ahead of time.

| Dimension | `group_ids` | `external_group_id` |
| :--- | :--- | :--- |
| Primary purpose | Grants access to locally managed Looker groups, folders, roles, user attributes, and agents | Creates an isolated folder where embed users in one customer organization share reports |
| Where managed | Created in the Looker Admin UI or via the Groups API | Provisioned automatically by Looker from the embed session payload |
| Groups per user | Multiple (`list[str]`, such as `["8", "12"]`) | At most one (`str`, such as `"Levi's"`) |
| Folder behavior | Uses explicit Access Control List (ACL) entries on standard **Shared** folders | Auto-creates a folder under **Embed Groups** (labeled **Group** in the embedded UI) |
| Visibility and isolation | Shared with any Looker user or embed user in those same Looker groups | Restricted to embed users passing the same `external_group_id` (plus Looker Admins) |
| Usage in this demo | `["8"]` (`Embed Demo Users`) for shared dashboards, Data Apps, and agents | Active brand name as-is (`Levi's`, `Calvin Klein`, `Allegra K`, `Columbia`) |

## Why use `group_ids`

Use `group_ids` whenever an embed user needs access to resources, credentials, or policies managed inside Looker rather than owned by one customer tenant. Because `group_ids` accepts an array, a single embed user can belong to several Looker groups at once (for example, a product-tier group plus a regional content group).

### Content access for folders, Boards, agents, and extensions

Looker's standard **Shared** folder tree relies on explicit group or user ACLs. In `looker-embed-demo`, passing `group_ids: ["8"]` enrolls every embed role (`viewer`, `gemini`, and `explorer`) in `Embed Demo Users` so visitors get view-only access to the portal's curated dashboards, Looks, and `"Data Apps"` subfolder (`LOOKER_FOLDER_ID`). Boards inherit access through those same group and folder permissions.

Conversational Analytics agents start private to their creator. Non-admin embed users hit HTTP `403` or `"Agent not found"` unless a group they belong to has `view` access on the agent's `content_metadata_id`. Watch out for `admin_agents` in multi-tenant environments, because that permission bypasses group isolation and exposes agents across tenants. Looker also uses the built-in **Extensions Only** group when you want `/spartan` full-screen extensions to block navigation to other Looker pages.

### User attributes and hidden values

Assigning hidden user attributes (**Hide Values = Yes** with a **Domain Allowlist**) to a Looker group is the safest way to pass secrets like database passwords or Data Action / Action Hub tokens (`user_attribute_param`) to embed users without placing them in the embed URL or session payload.

User attributes sent directly in the embed payload act as user-level overrides and win over group values. When you omit an attribute from the embed payload, Looker resolves it from `group_ids` using the rank order configured in **Admin → User Attributes → Group Values**. That same mechanism lets `group_ids` drive LookML `access_filter` and `access_grant` rules, Liquid expressions (`{{ _user_attributes[...] }}`), `locale`, `number_format`, and `landing_page`.

### Parameterized database connections

Group-assigned user attributes can parameterize a Looker database connection's **Host**, **Port**, **Database**, **Schema**, **Username**, **Password**, and **Additional JDBC parameters**. Teams use this to route different customer groups to separate warehouses, projects, or credentials from a single LookML model, such as Snowflake `warehouse={{ _user_attributes['snowflake_warehouse'] }}` or BigQuery **Max Billing Gigabytes** and JDBC `labels`, `ProjectId`, or `DefaultDataset`.

Keep three connection constraints in mind:

* Parameterizing connection fields requires separate **PDT Overrides** credentials if the connection builds Persistent Derived Tables. BigQuery **Max Billing Gigabytes** is the documented exception that does not require PDT Overrides.
* The **Host** field rejects user attributes configured with **User Access = Edit**.
* On Snowflake connections using Key Pair authentication, hidden user attributes are not supported in **Additional JDBC parameters** (non-hidden attributes such as `warehouse` still work).

### Roles and permissions

Roles attached to locally managed Looker groups in `group_ids` combine additively with the `permissions` and `models` passed in the embed session. If a Looker group grants `explore` on `model_a` while the embed session grants `access_data` and `see_looks` on `model_b`, the embed user receives both.

Only locally managed Looker groups apply here. Embed users do not inherit roles from SAML or OIDC reflected groups. Even though group roles work, splitting permissions between Looker groups and the embed payload makes access bugs much harder to trace. Most teams keep `permissions` and `models` in the embed payload unless they deliberately manage tier entitlements inside Looker.

### Email domain allowlists and Closed System isolation

The `looker_internal_email_domain_allowlist` user attribute lets each Looker group restrict which email domains embed users with `schedule_look_emails` or `create_alerts` can send to, without granting `schedule_external_look_emails`. A user's effective allowlist is the union of the instance-wide allowlist and the values on all of their groups.

When Looker's Closed System mode is turned on, non-admin users without `see_users` can only see users and groups they share a Looker group with across **Manage Access** dialogs and API endpoints such as `/groups/{id}/users`, `/folders`, and `/dashboards`. Passing `external_group_id` by itself does not scope those endpoints, so tenant-specific Looker groups in `group_ids` are still needed if you rely on Closed System isolation there.

## Sharing reports across a customer organization with `external_group_id`

Use `external_group_id` when coworkers inside the same customer organization need a shared folder to save, edit, and view custom Looks and dashboards without any other tenant seeing them.

When an embed session includes `external_group_id`, Looker handles provisioning automatically:

1. Looker finds or creates an embed-exclusive group named `Embed Shared Group <external_group_id>`.
2. Looker creates a matching folder under the **Embed Groups** root space (`is_embed_shared_root = true`) whose `name` and `external_id` both match `external_group_id`.
3. Looker grants Manage Access and Edit permission on that folder to every embed user presenting the same `external_group_id`.

Admins see the folder under **Embed Groups** in the Looker Browse hierarchy, while embed users see it labeled **Group** inside embedded folder browsers and Save modals. Regular non-admin Looker users and embed users with any other `external_group_id` cannot open or query content in that folder.

### Required permissions for organization sharing

Grant permissions based on whether the embed user only views team reports or also builds and edits them.

| Permission | Purpose | Included in demo `explorer` role |
| :--- | :--- | :--- |
| `access_data` | Base permission needed to run queries | Yes |
| `see_looks` | View saved Looks | Yes |
| `see_user_dashboards` | View user-defined dashboards and browse embed folders | Yes |
| `explore` | Open Explores and build new queries | Yes |
| `save_content` | Save, edit, and delete Looks and dashboards in personal and **Group** folders | Yes |
| `embed_browse_spaces` | Browse folders and favorite content inside embedded iframes | Yes |
| `embed_save_shared_space` | Save content into Looker's top-level **Shared** folder | No (intentionally omitted) |

NOTE: Embed users do not need `embed_save_shared_space` to see or save reports inside their `external_group_id` (**Group**) folder. Looker always includes the **Group** folder in the embedded Save dialog when `external_group_id` is set, and `embed_save_shared_space` only opens up saving into the global **Shared** folder. Leaving `embed_save_shared_space` off stops tenants from accidentally saving private reports into cross-tenant shared folders.

## How `looker-embed-demo` maps `brand` to `external_group_id`

The portal treats each selectable brand as a simulated customer organization. Every session sends `group_ids: ["8"]` for portal-wide curated content alongside the trimmed brand name as-is for `external_group_id`. Passing the display name directly (spaces and apostrophes are valid in Looker) lets Looker name the auto-created folder `Levi's`, `Calvin Klein`, `Allegra K`, or `Columbia` so the portal UI can read `folder.name` straight from the Looker API without converting slugs back to display labels.

| Portal brand (`user_attributes.brand`) | `external_group_id` and Looker `folder.name` | Looker auto-created group name |
| :--- | :--- | :--- |
| `Levi's` | `Levi's` | `Embed Shared Group Levi's` |
| `Calvin Klein` | `Calvin Klein` | `Embed Shared Group Calvin Klein` |
| `Allegra K` | `Allegra K` | `Embed Shared Group Allegra K` |
| `Columbia` | `Columbia` | `Embed Shared Group Columbia` |

In the backend, `LookerUser` and `CookielessAcquireRequest` in [backend/app/models.py](../backend/app/models.py) require a trimmed, non-empty `external_group_id` string next to `group_ids`. When `POST /api/looker/login` runs in [backend/app/api/endpoints/auth.py](../backend/app/api/endpoints/auth.py), it stores `body_req.brand` as `external_group_id` on `LookerUser`. Both `provision_embed_user` and `acquire_cookieless_session` in [backend/app/services/looker.py](../backend/app/services/looker.py) require `external_group_id` and pass it alongside `group_ids` to `sdk.acquire_embed_cookieless_session`. If an older cached `looker-user` cookie fails schema validation, [backend/app/middleware.py](../backend/app/middleware.py) clears the cached session cookies (`looker-user`, `looker-embed-tokens`, and `looker-access-token`) and prompts a fresh login while keeping `looker-external-user-id` intact so returning visitors keep their Looker user ID and saved content.

On the frontend, `getRoleUserObject` in [frontend/src/config/constants.ts](../frontend/src/config/constants.ts) and the fallback JSON in [UserDetailsDialog.tsx](../frontend/src/components/dialogs/UserDetailsDialog/UserDetailsDialog.tsx) display `external_group_id` alongside `group_ids` in the payload flyout and user profile modal. In [report-viewer.tsx](../frontend/src/routes/report-viewer.tsx), a top-of-sidebar toggle switches between `Personal` and the dynamic Looker `folder.name` tab.

## Discovering the organization folder via Looker API 4.0

If you build a custom report browser with the embed user's API token, do not read `embed_group_folder_id` or `personal_folder_id` from `me()` (`GET /api/4.0/user`). Looker unconditionally serializes embed users with `UserPublicMapper` on that endpoint, so client SDKs receive `null` for both fields even when the folders exist.

Instead, list children of Looker's built-in `embed_shared` root folder alias (`GET /api/4.0/folders/embed_shared/children`). That single call returns the embed user's auto-created group folder with its `id`, display `name`, and `external_id`, and avoids scanning folders by name:

```typescript
const children = await sdk.ok(
  sdk.folder_children({
    folder_id: "embed_shared",
    fields: "id,name,external_id",
  })
)

const groupFolder =
  children.find((f) => f.id && f.external_id === activeExternalGroupId) ??
  children.find((f) => f.id && f.external_id)

if (groupFolder?.id) {
  const [dashboards, looks] = await Promise.all([
    sdk.ok(sdk.folder_dashboards(groupFolder.id, "id,slug,title,folder_id")),
    sdk.ok(sdk.folder_looks(groupFolder.id, "id,title,folder_id")),
  ])
  // groupFolder.name holds the dynamic label (for example, "Levi's")
}
```

Matching on `external_id` stays reliable if an admin renames the folder in Looker, and skips any unrelated inheriting child folder created under **Embed Groups** whose `external_id` is blank. If you call Looker server-side with an admin API credential instead, `user()` and `user_for_credential("embed", external_user_id)` do return `embed_group_folder_id` and `personal_folder_id`.

NOTE: On admin calls, use `embed_group_folder_id` in Looker API 4.0. The older `embed_group_space_id` field is deprecated.

## Moving and copying reports into the group folder

Reports shown in a portal often come from two places: the user's own personal folder and read-only shared folders granted through `group_ids`. Because an embed user only has `view` access on shared folders, resolve the personal folder ID (for example via `search_folders({ creator_id: me.id })` or `folder("personal")`) and compare each report's `folder_id` against it:

* If `item.folder_id === personalFolderId`, offer **Move to** and call `move_dashboard` or `move_look`.
* If `item.folder_id !== personalFolderId`, offer **Copy to** and call `copy_dashboard` (for user-defined dashboards), `import_lookml_dashboard` (for LookML dashboards whose ID contains `::`), or `copy_look`.

Looker's `copy_dashboard` endpoint only accepts numeric user-defined dashboard IDs and returns HTTP `404` for LookML dashboards such as `embed_demo::brand_overview`. Always check for `::` and route LookML dashboards through `import_lookml_dashboard`.

Every move, copy, and import call can fail with validation errors such as HTTP `422` when a report with the same title already exists in the destination folder (for example, importing the same LookML dashboard twice). Check `res.ok` and read `res.error.errors[].message` before falling back to `res.error.message` so the UI surfaces the real reason and stays on the current view:

```typescript
async function shareToGroupFolder(
  sdk: Looker40SDK,
  item: { id: string; type: "dashboard" | "look"; folder_id?: string | null },
  personalFolderId: string | null,
  groupFolderId: string
) {
  const isPersonal = Boolean(personalFolderId && item.folder_id === personalFolderId)

  const res =
    item.type === "look"
      ? isPersonal
        ? await sdk.move_look(item.id, groupFolderId)
        : await sdk.copy_look(item.id, groupFolderId)
      : isPersonal
        ? await sdk.move_dashboard(item.id, groupFolderId)
        : item.id.includes("::")
          ? await sdk.import_lookml_dashboard(item.id, groupFolderId)
          : await sdk.copy_dashboard(item.id, groupFolderId)

  if (!res.ok) {
    const detail =
      res.error?.errors?.map((e) => e.message).filter(Boolean).join(". ") ||
      res.error?.message ||
      "Failed to share report"
    throw new Error(detail)
  }

  return res.value
}
```

In `looker-embed-demo`, [useFolderReports.ts](../frontend/src/hooks/useFolderReports.ts) implements this logic in `getShareToGroupAction` and `shareReportToGroupFolder`. After a move or copy succeeds, [report-viewer.tsx](../frontend/src/routes/report-viewer.tsx) refreshes the folder lists, switches the toggle to the group tab, and loads the moved or copied asset right away. If Looker rejects the request, an inline error banner reports the failure without changing tabs.

## Operational limits and caveats

Plan around four Looker platform constraints before rolling `external_group_id` out to production:

* Keep `external_group_id` at or below 81 characters. Looker prefixes `"Embed Shared Group "` (19 characters) and caps folder names at 100 characters (`19 + 81 = 100`), so values longer than 81 characters risk truncation and collision suffixes.
* Each embed user can belong to only one `external_group_id` at a time. Passing a new `external_group_id` for an existing `external_user_id` moves that user out of the previous external group and into the new one, while leaving the old folder intact for remaining users in that organization.
* Sub-folder permission hierarchies inside an `external_group_id` folder are not supported. Every user passing the same `external_group_id` gets Manage Access and Edit on that folder unless a Looker Admin manually downgrades the folder ACL to View.
* Leave `View` access intact for embed groups on the **Embed Groups** root folder in Looker Admin.

CAUTION: Removing an embed group's `View` access from the **Embed Groups** root folder causes subsequent logins for that `external_group_id` to fail with `HierarchyConstraintViolation`.
