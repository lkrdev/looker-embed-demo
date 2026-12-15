import { useQuery, keepPreviousData } from '@tanstack/react-query'
import type { Looker40SDK } from '@looker/sdk'
import { LOOKER_FOLDER_ID, DATA_APPS_SUBFOLDER_NAME } from '../config/constants'

export interface FolderReportSummary {
  id: string
  slug?: string | null
  title: string
  folderId?: string | null
  canCopy?: boolean
}

export interface PersonalReportItem extends FolderReportSummary {
  type: 'dashboard' | 'look'
}

export type ShareToGroupAction = 'move' | 'copy'

const normalizeReports = (
  items?: any[] | null,
  fallbackFolderId?: string | null
): FolderReportSummary[] =>
  (items || []).flatMap((item) =>
    item?.id != null
      ? [
          {
            id: String(item.id),
            slug: item.slug ?? null,
            title: item.title ?? '',
            folderId:
              item.folder_id != null
                ? String(item.folder_id)
                : fallbackFolderId ?? null,
            ...(typeof item.can?.copy === 'boolean' ? { canCopy: item.can.copy } : {}),
          },
        ]
      : []
  )

export function extractLookerErrorMessage(err: unknown, fallback: string): string {
  if (!err) return fallback
  if (typeof err === 'string') return err
  if (typeof err === 'object') {
    const obj = err as { message?: unknown; errors?: Array<{ message?: unknown }> }
    const details = Array.isArray(obj.errors)
      ? obj.errors.map((e) => (typeof e?.message === 'string' ? e.message.trim() : '')).filter(Boolean)
      : []
    if (details.length > 0) return Array.from(new Set(details)).join('. ')
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim()
  }
  return fallback
}

export function getShareToGroupAction(
  itemFolderId?: string | null,
  personalFolderId?: string | null
): ShareToGroupAction {
  return personalFolderId && itemFolderId && String(itemFolderId) === String(personalFolderId)
    ? 'move'
    : 'copy'
}

export async function shareReportToGroupFolder(
  sdk: Looker40SDK,
  params: {
    id: string
    type: 'dashboard' | 'look'
    sourceFolderId?: string | null
    personalFolderId?: string | null
    targetGroupFolderId: string
  }
): Promise<{ action: ShareToGroupAction; report: FolderReportSummary }> {
  const action = getShareToGroupAction(params.sourceFolderId, params.personalFolderId)

  let res: any
  try {
    if (params.type === 'look') {
      res =
        action === 'move'
          ? await sdk.move_look(params.id, params.targetGroupFolderId)
          : await sdk.copy_look(params.id, params.targetGroupFolderId)
    } else if (action === 'move') {
      res = await sdk.move_dashboard(params.id, params.targetGroupFolderId)
    } else if (params.id.includes('::')) {
      res = await sdk.import_lookml_dashboard(params.id, params.targetGroupFolderId)
    } else {
      res = await sdk.copy_dashboard(params.id, params.targetGroupFolderId)
    }
  } catch (err) {
    throw new Error(extractLookerErrorMessage(err, `Failed to ${action} ${params.type}`))
  }

  if (!res?.ok) {
    throw new Error(
      extractLookerErrorMessage(res?.error, `Failed to ${action} ${params.type}`)
    )
  }

  const saved = res.value as {
    id?: string | number
    slug?: string | null
    title?: string | null
    folder_id?: string | null
  }
  if (saved?.id == null) {
    throw new Error(`Looker did not return a report ID after ${action}`)
  }

  return {
    action,
    report: {
      id: String(saved.id),
      slug: saved.slug ?? null,
      title: saved.title ?? '',
      folderId:
        saved.folder_id != null
          ? String(saved.folder_id)
          : params.targetGroupFolderId,
    },
  }
}

const DASHBOARD_FIELDS = 'id,slug,title,description,folder_id'
const LOOK_FIELDS = 'id,title,description,folder_id'

const fetchFolderItems = (sdk: Looker40SDK, folderId: string) =>
  Promise.all([
    sdk.folder_dashboards(folderId, DASHBOARD_FIELDS),
    sdk.folder_looks(folderId, LOOK_FIELDS),
  ])

export function useSharedReports(
  lookerBrowserSdk: Looker40SDK,
  enabled = true,
  authTrigger = 0
) {
  return useQuery({
    queryKey: ['looker-folder-reports', LOOKER_FOLDER_ID, authTrigger, 'v4'],
    enabled,
    queryFn: async () => {
      console.log('Fetching Looker reports for folder ID:', LOOKER_FOLDER_ID)
      const [[dashboardsRes, looksRes], childrenRes] = await Promise.all([
        fetchFolderItems(lookerBrowserSdk, LOOKER_FOLDER_ID),
        lookerBrowserSdk.folder_children({
          folder_id: LOOKER_FOLDER_ID,
          fields: 'id,name',
        }),
      ])
      if (!dashboardsRes.ok) {
        throw new Error(
          dashboardsRes.error?.message || 'Failed to fetch folder dashboards'
        )
      }

      let dataApps: FolderReportSummary[] = []
      if (childrenRes.ok && Array.isArray(childrenRes.value)) {
        const target = DATA_APPS_SUBFOLDER_NAME.toLowerCase()
        const sub = childrenRes.value.find(
          (f) => f.id && (f.name || '').trim().toLowerCase() === target
        )
        if (sub?.id) {
          const appsRes = await lookerBrowserSdk.folder_dashboards(
            String(sub.id),
            `${DASHBOARD_FIELDS},can`
          )
          if (appsRes.ok) dataApps = normalizeReports(appsRes.value, String(sub.id))
        }
      }

      return {
        dashboards: normalizeReports(dashboardsRes.value, LOOKER_FOLDER_ID),
        dataApps,
        looks: looksRes.ok
          ? normalizeReports(looksRes.value, LOOKER_FOLDER_ID)
          : [],
      }
    },
    staleTime: 10 * 60 * 1000, // 10 minutes cache
    placeholderData: keepPreviousData,
  })
}

export function usePersonalReports(
  lookerBrowserSdk: Looker40SDK,
  enabled = true,
  authTrigger = 0
) {
  return useQuery({
    queryKey: ['looker-folder-personal', authTrigger, 'v3'],
    enabled,
    queryFn: async (): Promise<{ folderId: string | null; items: PersonalReportItem[] }> => {
      try {
        const me = await lookerBrowserSdk.ok(
          lookerBrowserSdk.me('id,personal_folder_id')
        )
        if (!me.id) return { folderId: null, items: [] }

        let userFolderId = me.personal_folder_id ? String(me.personal_folder_id) : null
        if (!userFolderId) {
          const userFolders = await lookerBrowserSdk.ok(
            lookerBrowserSdk.search_folders({
              creator_id: me.id,
            })
          )
          userFolderId = userFolders[0]?.id ? String(userFolders[0].id) : null
        }
        if (!userFolderId) return { folderId: null, items: [] }

        const [userDashboardsRes, userLooksRes] = await fetchFolderItems(
          lookerBrowserSdk,
          userFolderId
        )

        const userDashboards: PersonalReportItem[] = userDashboardsRes.ok
          ? normalizeReports(userDashboardsRes.value, userFolderId).map((d) => ({
              ...d,
              type: 'dashboard' as const,
            }))
          : []
        const userLooks: PersonalReportItem[] = userLooksRes.ok
          ? normalizeReports(userLooksRes.value, userFolderId).map((l) => ({
              ...l,
              type: 'look' as const,
            }))
          : []

        return { folderId: userFolderId, items: [...userDashboards, ...userLooks] }
      } catch (err) {
        console.warn('Could not fetch user personal folder reports:', err)
        return { folderId: null, items: [] }
      }
    },
    staleTime: 2 * 60 * 1000, // 2 minutes cache
    placeholderData: keepPreviousData,
  })
}

export interface GroupReportsResult {
  folderId: string | null
  folderName: string | null
  dashboards: FolderReportSummary[]
  looks: FolderReportSummary[]
}

const EMPTY_GROUP_REPORTS: GroupReportsResult = {
  folderId: null,
  folderName: null,
  dashboards: [],
  looks: [],
}

export async function fetchGroupReports(
  lookerBrowserSdk: Looker40SDK,
  externalGroupId?: string | null
): Promise<GroupReportsResult> {
  try {
    // Looker's GET /api/4.0/user (me) uses UserPublicMapper for embed users and omits
    // embed_group_folder_id; list the built-in 'embed_shared' root folder instead.
    const childrenRes = await lookerBrowserSdk.folder_children({
      folder_id: 'embed_shared',
      fields: 'id,name,external_id',
    })
    if (!childrenRes.ok || !Array.isArray(childrenRes.value)) {
      return EMPTY_GROUP_REPORTS
    }

    const target = externalGroupId?.trim()
    const groupFolder =
      childrenRes.value.find((f) => f.id && target && f.external_id === target) ??
      childrenRes.value.find((f) => f.id && f.external_id)
    if (!groupFolder?.id) {
      return EMPTY_GROUP_REPORTS
    }

    const groupFolderId = String(groupFolder.id)
    const [dashboardsRes, looksRes] = await fetchFolderItems(
      lookerBrowserSdk,
      groupFolderId
    )

    return {
      folderId: groupFolderId,
      folderName: groupFolder.name || groupFolder.external_id || null,
      dashboards: dashboardsRes.ok
        ? normalizeReports(dashboardsRes.value, groupFolderId)
        : [],
      looks: looksRes.ok
        ? normalizeReports(looksRes.value, groupFolderId)
        : [],
    }
  } catch (err) {
    console.warn('Could not fetch embed group folder reports:', err)
    return EMPTY_GROUP_REPORTS
  }
}

export function useGroupReports(
  lookerBrowserSdk: Looker40SDK,
  enabled = true,
  authTrigger = 0,
  externalGroupId?: string | null
) {
  return useQuery({
    queryKey: ['looker-folder-group', authTrigger, externalGroupId?.trim() ?? '', 'v2'],
    enabled,
    queryFn: () => fetchGroupReports(lookerBrowserSdk, externalGroupId),
    staleTime: 2 * 60 * 1000, // 2 minutes cache
    placeholderData: keepPreviousData,
  })
}
