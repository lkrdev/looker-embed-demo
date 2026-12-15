import { useState, useEffect, useMemo, useRef } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { LookerEmbedExSDK } from '@looker/embed-sdk'

import {
  ArrowLeft,
  Plus,
  RefreshCw,
  LayoutDashboard,
  FileBarChart,
  Sparkles,
  RotateCw,
  ChevronDown,
  Trash2,
  FolderInput,
  Copy,
  X,
} from 'lucide-react'

import { EmbedPlaceholder, AccessDenied, SourceHighlighter } from '../components'
import { usePortal } from '../context/PortalContext'
import { EXPLORE_PATH, isRouteGated } from '../config/constants'
import { configureCookielessSDK } from '../services'
import type { ReportItem } from '../types'
import {
  useSharedReports,
  usePersonalReports,
  useGroupReports,
  getShareToGroupAction,
  shareReportToGroupFolder,
  extractLookerErrorMessage,
  type ShareToGroupAction,
} from '../hooks'
import { useLingui } from '@lingui/react'
import { ReportViewer as ReportViewerText } from '../config/ReportViewer'
import styles from './report-viewer.module.css'

export interface ReportViewerSearch {
  dashboard?: string | number
  look?: string | number
  explore?: string
  tab?: 'group'
}

const toSearchKey = (v: unknown): string | number | undefined =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v
      ? /^\d+$/.test(v)
        ? Number(v)
        : v
      : undefined

export function validateReportViewerSearch(search: Record<string, unknown>): ReportViewerSearch {
  const dashboard = toSearchKey(search.dashboard)
  const look = toSearchKey(search.look)
  const explore = typeof search.explore === 'string' && search.explore ? search.explore : undefined
  const tab = search.tab === 'group' ? 'group' : undefined
  return {
    ...(dashboard !== undefined ? { dashboard } : {}),
    ...(look !== undefined ? { look } : {}),
    ...(explore !== undefined ? { explore } : {}),
    ...(tab !== undefined ? { tab } : {}),
  }
}

export const Route = createFileRoute('/report-viewer')({
  validateSearch: validateReportViewerSearch,
  component: ReportViewer,
})

// ponytail: Looker evaluates inline `_theme` overrides via Turboload ONLY on initial iframe document load
// (not on SPA `loadUrl` from `/embed/preload`); mounting Data Apps directly with `createDashboardWithId`
// applies `_theme` on boot and hides Looker's native extension-layout dashboard header (b/589962418).
const DATA_APP_THEME_OVERRIDE = JSON.stringify({
  show_dashboard_header: false,
  show_title: false,
  show_filters_bar: false,
  tile_shadow: false,
  page_margin_top: '0px',
  page_margin_bottom: '0px',
  page_margin_sides: '0px',
})

function DataAppEmbedFrame({ reportId, embedTheme }: { reportId: string; embedTheme: string }) {
  const { lookerHost, authTrigger, isLoadingConfig } = usePortal()
  const hostRef = useRef<HTMLDivElement>(null)
  const [isReady, setIsReady] = useState(false)
  const [embedError, setEmbedError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let fallbackTimer: number | undefined
    const el = hostRef.current
    if (isLoadingConfig || !lookerHost || !el) return

    el.replaceChildren()
    setIsReady(false)
    setEmbedError(null)

    const markReady = () => {
      if (!active) return
      window.clearTimeout(fallbackTimer)
      setIsReady(true)
    }

    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'embed-demo-theme-request') {
        markReady()
      }
    }
    window.addEventListener('message', onMessage)

    const sdk = new LookerEmbedExSDK()
    configureCookielessSDK(sdk, lookerHost, () => active)

    sdk
      .createDashboardWithId(reportId)
      .appendTo(el)
      .withAllowAttr('fullscreen')
      .withTheme(embedTheme)
      .withParams({ _theme: DATA_APP_THEME_OVERRIDE })
      .build()
      .connect({ waitUntilLoaded: true })
      .then(() => {
        if (!active) {
          el.replaceChildren()
          return
        }
        // Fallback reveal for Data Apps that don't emit embed-demo-theme-request
        fallbackTimer = window.setTimeout(markReady, 1800)
      })
      .catch((err) => {
        if (!active) return
        console.error('Data App embed connection error:', err)
        setEmbedError(err?.message || 'Failed to load Data App')
        markReady()
      })

    return () => {
      active = false
      window.clearTimeout(fallbackTimer)
      window.removeEventListener('message', onMessage)
      el.replaceChildren()
    }
  }, [reportId, embedTheme, authTrigger, lookerHost, isLoadingConfig])

  return (
    <div className="relative flex-grow flex-col h-full w-full" style={{ backgroundColor: 'var(--background)', minHeight: 0 }}>
      {!isReady && (
        <div
          className="flex-center gap-2"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 10,
            backgroundColor: 'var(--background)',
            borderRadius: 'var(--radius-xl)',
            border: '1px solid var(--border)',
          }}
        >
          <div className="spinner" />
        </div>
      )}
      {embedError && (
        <div className="flex-center h-full w-full p-6 text-muted">
          <span>{embedError}</span>
        </div>
      )}
      <SourceHighlighter
        sourceType="iframe"
        className="flex-grow flex-col h-full w-full"
        style={embedError ? { display: 'none' } : { minHeight: 0 }}
      >
        <div
          ref={hostRef}
          className="portal-pane looker-iframe-container"
          style={{
            flex: 1,
            minHeight: 0,
            display: embedError ? 'none' : undefined,
            backgroundColor: 'var(--background)',
            opacity: isReady ? 1 : 0,
            transition: 'opacity 160ms ease-out',
          }}
        />
      </SourceHighlighter>
    </div>
  )
}

function getReportTargetUrl(report: ReportItem, embedTheme: string): string {
  if (report.type === 'dashboard') {
    return `/embed/dashboards/${report.id}?theme=${embedTheme}`
  }
  if (report.type === 'look') {
    return `/embed/looks/${report.id}?theme=${embedTheme}`
  }
  if (report.type === 'explore') {
    return `/embed/explore/${report.id}?theme=${embedTheme}`
  }
  return report.id
}

const sortByTitle = <T extends { title?: string | null }>(items?: T[] | null): T[] =>
  items ? [...items].sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })) : []

function ReportViewer() {
  const {
    lookerBrowserSdk,
    connectionState,
    navigateIframe,
    setIframeAnchor,
    embedTheme,
    selectedType,
    brand,
    isLoadingConfig,
    authTrigger,
  } = usePortal()
  const { i18n } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const [selectedReport, setSelectedReport] = useState<ReportItem | null>(null)
  const lastLoadedUrlRef = useRef('')
  const lastHydratedKeyRef = useRef('')

  // Folder Scope (URL-backed: omit ?tab on Personal, set ?tab=group on Group) & Collapsible Headers State
  const folderScope: 'personal' | 'group' = search.tab === 'group' ? 'group' : 'personal'
  const emptyTabSearch = (): ReportViewerSearch => (folderScope === 'group' ? { tab: 'group' } : {})
  const [isDashboardsOpen, setIsDashboardsOpen] = useState(true)
  const [isDataAppsOpen, setIsDataAppsOpen] = useState(true)
  const [isUserCreatedOpen, setIsUserCreatedOpen] = useState(true)
  const [isLooksOpen, setIsLooksOpen] = useState(false)
  const [isGroupDashboardsOpen, setIsGroupDashboardsOpen] = useState(true)
  const [isGroupLooksOpen, setIsGroupLooksOpen] = useState(true)

  // Fetch Dashboards and Looks from shared, personal, and embed group folders
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const canQueryFolders = !isLoadingConfig && !isRouteGated('/report-viewer', selectedType)

  const {
    data: sharedReportsData,
    isPending: isSharedLoading,
    isRefetching: isSharedRefetching,
    refetch: refetchShared,
  } = useSharedReports(lookerBrowserSdk, canQueryFolders, authTrigger)

  const {
    data: personalReportsData,
    isPending: isPersonalLoading,
    isRefetching: isPersonalRefetching,
    refetch: refetchPersonal,
  } = usePersonalReports(lookerBrowserSdk, canQueryFolders, authTrigger)

  const {
    data: groupReportsData,
    isPending: isGroupLoading,
    isRefetching: isGroupRefetching,
    refetch: refetchGroup,
  } = useGroupReports(lookerBrowserSdk, canQueryFolders, authTrigger, brand.trim())

  const handleScopeChange = (nextScope: 'personal' | 'group') => {
    if (nextScope === folderScope) return
    const { tab: _tab, ...rest } = search
    navigate({ search: nextScope === 'group' ? { ...rest, tab: 'group' } : rest })
    if (nextScope === 'group' && canQueryFolders) void refetchGroup()
  }

  const personalFolderId = personalReportsData?.folderId ?? null
  const groupFolderId = groupReportsData?.folderId ?? null
  const groupLabel =
    groupReportsData?.folderName ||
    brand ||
    i18n._(ReportViewerText.TAB_GROUP_FALLBACK)

  const sortedDashboards = useMemo(() => sortByTitle(sharedReportsData?.dashboards), [sharedReportsData?.dashboards])
  const sortedDataApps = useMemo(() => sortByTitle(sharedReportsData?.dataApps), [sharedReportsData?.dataApps])
  const sortedPersonalReports = useMemo(() => sortByTitle(personalReportsData?.items), [personalReportsData?.items])
  const sortedLooks = useMemo(() => sortByTitle(sharedReportsData?.looks), [sharedReportsData?.looks])
  const sortedGroupDashboards = useMemo(() => sortByTitle(groupReportsData?.dashboards), [groupReportsData?.dashboards])
  const sortedGroupLooks = useMemo(() => sortByTitle(groupReportsData?.looks), [groupReportsData?.looks])
  const groupReportCount = sortedGroupDashboards.length + sortedGroupLooks.length

  const handleShareToGroup = async (
    e: React.MouseEvent,
    item: {
      type: 'dashboard' | 'look'
      id: string
      title: string
      folderId?: string | null
    }
  ) => {
    e.stopPropagation()
    if (!lookerBrowserSdk || !groupFolderId) return

    const action = getShareToGroupAction(item.folderId, personalFolderId)
    setActionError(null)
    setSharingId(item.id)
    try {
      const result = await shareReportToGroupFolder(lookerBrowserSdk, {
        id: item.id,
        type: item.type,
        sourceFolderId: item.folderId,
        personalFolderId,
        targetGroupFolderId: groupFolderId,
      })

      await Promise.all(
        result.action === 'move'
          ? [refetchPersonal(), refetchGroup()]
          : [refetchGroup()]
      )

      if (item.type === 'dashboard') setIsGroupDashboardsOpen(true)
      else setIsGroupLooksOpen(true)

      handleSelectReport(
        {
          type: item.type,
          id: result.report.id,
          slug: result.report.slug || undefined,
          title: result.report.title || item.title,
        },
        true,
        'group'
      )
    } catch (err) {
      const detail = extractLookerErrorMessage(
        err,
        `Failed to ${action} "${item.title}"`
      )
      console.error(`Failed to ${action} report to group folder:`, err)
      setActionError(`Could not ${action} "${item.title}" to ${groupLabel}: ${detail}`)
    } finally {
      setSharingId(null)
    }
  }

  const getRowShareProps = (item: {
    type: 'dashboard' | 'look'
    id: string
    title: string
    folderId?: string | null
  }) => {
    if (!groupFolderId) return {}
    const shareAction = getShareToGroupAction(item.folderId, personalFolderId)
    return {
      isSharing: sharingId === item.id,
      shareAction,
      shareLabel: `${i18n._(shareAction === 'move' ? ReportViewerText.MOVE_TO_PREFIX : ReportViewerText.COPY_TO_PREFIX)} ${groupLabel}`,
      onShareToGroup: (e: React.MouseEvent) => handleShareToGroup(e, item),
    }
  }

  const createReportButton = (
    <div className={styles.reportCreateBtnWrapper}>
      <button
        onClick={() =>
          handleSelectReport({
            type: 'explore',
            id: EXPLORE_PATH,
            title: i18n._(ReportViewerText.NEW_REPORT_PREFIX),
          })
        }
        className={styles.reportCreateBtn}
      >
        <Plus size={14} className="text-primary" />
        <span>{i18n._(ReportViewerText.CREATE_NEW_REPORT)}</span>
      </button>
    </div>
  )

  const renderGroupSection = (
    title: string,
    emptyText: string,
    type: 'dashboard' | 'look',
    items: typeof sortedGroupDashboards,
    isOpen: boolean,
    toggle: () => void
  ) => (
    <div className={`${styles.reportSection} ${isOpen ? styles.isOpen : styles.isClosed}`}>
      <button onClick={toggle} className={styles.reportSectionHeaderBtn} aria-expanded={isOpen}>
        <h4 className={styles.reportSectionTitle}>{title}</h4>
        <div className={`${styles.reportSectionChevron} ${isOpen ? styles.isOpen : styles.isClosed}`}>
          <ChevronDown size={14} />
        </div>
      </button>
      <div className={`${styles.reportSectionContentWrapper} ${isOpen ? styles.isOpen : styles.isClosed}`} aria-hidden={!isOpen}>
        <div className={styles.reportSectionContentInner}>
          <div className={styles.reportSectionList}>
            {isGroupLoading ? (
              <div className="flex-center py-4"><div className="spinner" /></div>
            ) : items.length === 0 ? (
              <div className={`${styles.reportItemBtn} text-muted italic`}>{emptyText}</div>
            ) : (
              items.map((item) => (
                <ReportItemRow
                  key={`group-${type}-${item.id}`}
                  id={item.id}
                  title={item.title}
                  type={type}
                  isSelected={selectedReport?.type === type && selectedReport?.id === item.id}
                  isDeleting={deletingId === item.id}
                  onSelect={() =>
                    handleSelectReport({
                      type,
                      id: item.id,
                      slug: type === 'dashboard' ? item.slug || undefined : undefined,
                      title: item.title,
                    })
                  }
                  onDelete={(e) => handleDeleteReport(e, type, item.id, item.title)}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  )

  const handleDeleteReport = async (
    e: React.MouseEvent,
    type: 'dashboard' | 'look',
    id: string,
    title: string
  ) => {
    e.stopPropagation()
    if (!lookerBrowserSdk) return
    if (!window.confirm(`Are you sure you want to delete "${title}"?`)) {
      return
    }

    setActionError(null)
    setDeletingId(id)
    try {
      if (type === 'dashboard') {
        await lookerBrowserSdk.ok(lookerBrowserSdk.delete_dashboard(id))
      } else {
        await lookerBrowserSdk.ok(lookerBrowserSdk.delete_look(id))
      }
      if (selectedReport?.id === id) {
        setSelectedReport(null)
        navigate({ search: emptyTabSearch() })
      }
      await Promise.all([refetchShared(), refetchPersonal(), refetchGroup()])
    } catch (err) {
      console.error('Failed to delete report:', err)
      setActionError(
        `Could not delete "${title}": ${extractLookerErrorMessage(err, 'Check browser console.')}`
      )
    } finally {
      setDeletingId(null)
    }
  }

  const handleSelectReport = (
    report: ReportItem,
    forceReload = false,
    scopeOverride?: 'personal' | 'group'
  ) => {
    setSelectedReport(report)
    const targetScope = scopeOverride ?? folderScope
    const tabParam: Pick<ReportViewerSearch, 'tab'> = targetScope === 'group' ? { tab: 'group' } : {}
    const nextSearch: ReportViewerSearch =
      report.type === 'dashboard' || report.type === 'data_app'
        ? { dashboard: toSearchKey(report.slug || String(report.id)), ...tabParam }
        : report.type === 'look'
          ? { look: toSearchKey(String(report.id)), ...tabParam }
          : report.type === 'explore'
            ? { explore: String(report.id), ...tabParam }
            : tabParam
    navigate({ search: nextSearch })

    if (report.type === 'data_app') {
      lastLoadedUrlRef.current = ''
      setIframeAnchor(null)
      return
    }
    const targetUrl = getReportTargetUrl(report, embedTheme)
    if (forceReload || lastLoadedUrlRef.current !== targetUrl) {
      lastLoadedUrlRef.current = targetUrl
      console.log('ReportViewer selecting report and navigating iframe:', report, targetUrl)
      navigateIframe(targetUrl)
    }
  }

  // Hydrate & synchronize selectedReport from URL search params (?dashboard=<slug|id>, ?look=<id>, ?explore=<path>)
  useEffect(() => {
    const dashKey = search.dashboard !== undefined ? String(search.dashboard) : ''
    const lookKey = search.look !== undefined ? String(search.look) : ''
    const matchesDashKey = (d: { id: string; slug?: string | null }, key: string) =>
      (d.slug && String(d.slug) === key) || d.id === key

    if (dashKey) {
      const hydrationKey = `d:${dashKey}`
      const isNewKey = lastHydratedKeyRef.current !== hydrationKey
      const appMatch = sortedDataApps.find((d) => matchesDashKey(d, dashKey))
      if (appMatch) {
        lastHydratedKeyRef.current = hydrationKey
        setIsDataAppsOpen(true)
        setSelectedReport((prev) =>
          prev?.type === 'data_app' && prev.id === appMatch.id
            ? prev
            : { type: 'data_app', id: appMatch.id, slug: appMatch.slug || undefined, title: appMatch.title }
        )
        return
      }
      const groupDashMatch = sortedGroupDashboards.find((d) => matchesDashKey(d, dashKey))
      const dashMatch =
        sortedDashboards.find((d) => matchesDashKey(d, dashKey)) ||
        sortedPersonalReports.find((d) => d.type === 'dashboard' && matchesDashKey(d, dashKey)) ||
        groupDashMatch
      if (dashMatch) {
        lastHydratedKeyRef.current = hydrationKey
        if (groupDashMatch) {
          setIsGroupDashboardsOpen(true)
          if (isNewKey && search.tab !== 'group') {
            navigate({ search: (prev) => ({ ...prev, tab: 'group' }), replace: true })
          }
        }
        setSelectedReport((prev) =>
          prev?.type === 'dashboard' && prev.id === dashMatch.id
            ? prev
            : { type: 'dashboard', id: dashMatch.id, slug: dashMatch.slug || undefined, title: dashMatch.title }
        )
      } else if (!isSharedLoading && !isPersonalLoading && !isGroupLoading) {
        lastHydratedKeyRef.current = hydrationKey
        setSelectedReport(null)
      }
      return
    }

    if (lookKey) {
      const hydrationKey = `l:${lookKey}`
      const isNewKey = lastHydratedKeyRef.current !== hydrationKey
      const sharedLook = sortedLooks.find((l) => l.id === lookKey)
      const groupLook = sortedGroupLooks.find((l) => l.id === lookKey)
      const lookMatch =
        sharedLook ||
        sortedPersonalReports.find((l) => l.type === 'look' && l.id === lookKey) ||
        groupLook
      if (lookMatch) {
        lastHydratedKeyRef.current = hydrationKey
        if (sharedLook) setIsLooksOpen(true)
        if (groupLook) {
          setIsGroupLooksOpen(true)
          if (isNewKey && search.tab !== 'group') {
            navigate({ search: (prev) => ({ ...prev, tab: 'group' }), replace: true })
          }
        }
        setSelectedReport((prev) =>
          prev?.type === 'look' && prev.id === lookMatch.id
            ? prev
            : { type: 'look', id: lookMatch.id, title: lookMatch.title }
        )
      } else if (!isSharedLoading && !isPersonalLoading && !isGroupLoading) {
        lastHydratedKeyRef.current = hydrationKey
        setSelectedReport(null)
      }
      return
    }

    if (search.explore) {
      lastHydratedKeyRef.current = `e:${search.explore}`
      setSelectedReport((prev) =>
        prev?.type === 'explore' && prev.id === search.explore
          ? prev
          : { type: 'explore', id: search.explore!, title: i18n._(ReportViewerText.NEW_REPORT_PREFIX) }
      )
      return
    }

    lastHydratedKeyRef.current = ''
    setSelectedReport(null)
  }, [
    search.dashboard,
    search.look,
    search.explore,
    search.tab,
    isSharedLoading,
    isPersonalLoading,
    isGroupLoading,
    sortedDataApps,
    sortedDashboards,
    sortedPersonalReports,
    sortedLooks,
    sortedGroupDashboards,
    sortedGroupLooks,
    navigate,
    i18n,
  ])

  // Re-navigate active non-Data-App report when connection warmboots (e.g., on Light/Dark or Brand theme switch)
  useEffect(() => {
    if (!selectedReport || selectedReport.type === 'data_app') {
      lastLoadedUrlRef.current = ''
      setIframeAnchor(null)
      return
    }
    if (connectionState !== 'connected') {
      lastLoadedUrlRef.current = ''
      return
    }
    const targetUrl = getReportTargetUrl(selectedReport, embedTheme)
    if (lastLoadedUrlRef.current !== targetUrl) {
      lastLoadedUrlRef.current = targetUrl
      navigateIframe(targetUrl)
    }
  }, [selectedReport, connectionState, embedTheme, navigateIframe, setIframeAnchor, lastLoadedUrlRef])

  const formattedDate = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
  const formattedTime = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  })

  if (isRouteGated('/report-viewer', selectedType)) {
    return <AccessDenied title="Report Viewer" />
  }

  return (
    <div className={`${styles.reportViewerContainer} ${selectedReport ? styles.hasSelection : ''}`}>
      <div className={styles.reportViewerSidebar}>
        <SourceHighlighter sourceType="api" className="h-full flex-col justify-between" style={{ minHeight: 0 }}>
          <div className={styles.reportViewerSidebarContent}>
          {/* Header */}
          <div className={styles.reportViewerHeader}>
            <h1 className={styles.reportViewerTitle}>{i18n._(ReportViewerText.TITLE)}</h1>
            <p className={styles.reportViewerTimestamp}>
              {i18n._(ReportViewerText.AS_OF)} {formattedDate} | {formattedTime}
            </p>
          </div>

          {/* Folder Scope Toggle: Personal | <Group Folder Name> */}
          <div className={styles.scopeToggle} role="tablist" aria-label="Report folder scope">
            <button
              type="button"
              role="tab"
              aria-selected={folderScope === 'personal'}
              onClick={() => handleScopeChange('personal')}
              className={`${styles.scopeToggleBtn} ${folderScope === 'personal' ? styles.active : ''}`}
            >
              <span>{i18n._(ReportViewerText.TAB_PERSONAL)}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={folderScope === 'group'}
              onClick={() => handleScopeChange('group')}
              className={`${styles.scopeToggleBtn} ${folderScope === 'group' ? styles.active : ''}`}
              title={groupLabel}
            >
              <span className={styles.scopeToggleLabel}>{groupLabel}</span>
              <span className={styles.scopeCountBadge}>{groupReportCount}</span>
            </button>
          </div>

          {actionError && (
            <div className={styles.reportErrorBanner} role="alert">
              <span className={styles.reportErrorText}>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className={styles.reportErrorDismissBtn}
                aria-label={i18n._(ReportViewerText.DISMISS_ERROR)}
                title={i18n._(ReportViewerText.DISMISS_ERROR)}
              >
                <X size={12} />
              </button>
            </div>
          )}

          <div className={styles.reportSectionsScroll}>
          {folderScope === 'personal' ? (
            <>
          {/* Dashboards Section (Collapsible) */}
          <div className={`${styles.reportSection} ${isDashboardsOpen ? styles.isOpen : styles.isClosed}`}>
            <button
              onClick={() => setIsDashboardsOpen(!isDashboardsOpen)}
              className={styles.reportSectionHeaderBtn}
              aria-expanded={isDashboardsOpen}
            >
              <h4 className={styles.reportSectionTitle}>{i18n._(ReportViewerText.SECTION_DASHBOARDS)}</h4>
              <div className={`${styles.reportSectionChevron} ${isDashboardsOpen ? styles.isOpen : styles.isClosed}`}>
                <ChevronDown size={14} />
              </div>
            </button>
            <div
              className={`${styles.reportSectionContentWrapper} ${isDashboardsOpen ? styles.isOpen : styles.isClosed}`}
              aria-hidden={!isDashboardsOpen}
            >
              <div className={styles.reportSectionContentInner}>
                <div className={styles.reportSectionList}>
                  {isSharedLoading ? (
                    <div className="flex-center py-4">
                      <div className="spinner" />
                    </div>
                  ) : sortedDashboards.length === 0 ? (
                    <div className={`${styles.reportItemBtn} text-muted italic`}>{i18n._(ReportViewerText.NO_DASHBOARDS)}</div>
                  ) : (
                    sortedDashboards.map((d) => {
                      const isSelected =
                        selectedReport?.type === 'dashboard' && selectedReport?.id === d.id
                      return (
                        <ReportItemRow
                          key={`dashboard-${d.id}`}
                          id={d.id}
                          title={d.title}
                          type="dashboard"
                          isSelected={isSelected}
                          isDeleting={deletingId === d.id}
                          {...getRowShareProps({ type: 'dashboard', id: d.id, title: d.title, folderId: d.folderId })}
                          onSelect={() =>
                            handleSelectReport({ type: 'dashboard', id: d.id, slug: d.slug || undefined, title: d.title })
                          }
                        />
                      )
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Data Apps Section (Collapsible, shown only when Data Apps subfolder has items) */}
          {sortedDataApps.length > 0 && (
            <div className={`${styles.reportSection} ${isDataAppsOpen ? styles.isOpen : styles.isClosed}`}>
              <button
                onClick={() => setIsDataAppsOpen(!isDataAppsOpen)}
                className={styles.reportSectionHeaderBtn}
                aria-expanded={isDataAppsOpen}
              >
                <h4 className={styles.reportSectionTitle}>{i18n._(ReportViewerText.SECTION_DATA_APPS)}</h4>
                <div className={`${styles.reportSectionChevron} ${isDataAppsOpen ? styles.isOpen : styles.isClosed}`}>
                  <ChevronDown size={14} />
                </div>
              </button>
              <div
                className={`${styles.reportSectionContentWrapper} ${isDataAppsOpen ? styles.isOpen : styles.isClosed}`}
                aria-hidden={!isDataAppsOpen}
              >
                <div className={styles.reportSectionContentInner}>
                  <div className={styles.reportSectionList}>
                    {sortedDataApps.map((d) => {
                      const isSelected =
                        selectedReport?.type === 'data_app' && selectedReport?.id === d.id
                      return (
                        <ReportItemRow
                          key={`data-app-${d.id}`}
                          id={d.id}
                          title={d.title}
                          type="data_app"
                          isSelected={isSelected}
                          isDeleting={deletingId === d.id}
                          {...(d.canCopy
                            ? getRowShareProps({ type: 'dashboard', id: d.id, title: d.title, folderId: d.folderId })
                            : {})}
                          onSelect={() =>
                            handleSelectReport({ type: 'data_app', id: d.id, slug: d.slug || undefined, title: d.title })
                          }
                        />
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* User Created Section (Collapsible & Empty except CTA) */}
          <div className={`${styles.reportSection} ${isUserCreatedOpen ? styles.isOpen : styles.isClosed}`}>
            <button
              onClick={() => setIsUserCreatedOpen(!isUserCreatedOpen)}
              className={styles.reportSectionHeaderBtn}
              aria-expanded={isUserCreatedOpen}
            >
              <h4 className={styles.reportSectionTitle}>{i18n._(ReportViewerText.SECTION_USER_CREATED)}</h4>
              <div className={`${styles.reportSectionChevron} ${isUserCreatedOpen ? styles.isOpen : styles.isClosed}`}>
                <ChevronDown size={14} />
              </div>
            </button>
            <div
              className={`${styles.reportSectionContentWrapper} ${isUserCreatedOpen ? styles.isOpen : styles.isClosed}`}
              aria-hidden={!isUserCreatedOpen}
            >
              <div className={styles.reportSectionContentInner}>
                <div className={styles.reportSectionList}>
                  {isPersonalLoading ? (
                    <div className="flex-center py-4">
                      <div className="spinner" />
                    </div>
                  ) : (
                    sortedPersonalReports.map((item) => {
                      const isSelected =
                        selectedReport?.type === item.type && selectedReport?.id === item.id
                      return (
                        <ReportItemRow
                          key={`${item.type}-${item.id}`}
                          id={item.id}
                          title={item.title}
                          type={item.type}
                          isSelected={isSelected}
                          isDeleting={deletingId === item.id}
                          {...getRowShareProps(item)}
                          onSelect={() =>
                            handleSelectReport({ type: item.type, id: item.id, slug: item.slug || undefined, title: item.title })
                          }
                          onDelete={(e) =>
                            handleDeleteReport(e, item.type, item.id, item.title)
                          }
                        />
                      )
                    })
                  )}
                  {createReportButton}
                </div>
              </div>
            </div>
          </div>

          {/* Looks Section (Collapsible) */}
          <div className={`${styles.reportSection} ${isLooksOpen ? styles.isOpen : styles.isClosed}`}>
            <button
              onClick={() => setIsLooksOpen(!isLooksOpen)}
              className={styles.reportSectionHeaderBtn}
              aria-expanded={isLooksOpen}
            >
              <h4 className={styles.reportSectionTitle}>{i18n._(ReportViewerText.SECTION_LOOKS)}</h4>
              <div className={`${styles.reportSectionChevron} ${isLooksOpen ? styles.isOpen : styles.isClosed}`}>
                <ChevronDown size={14} />
              </div>
            </button>
            <div
              className={`${styles.reportSectionContentWrapper} ${isLooksOpen ? styles.isOpen : styles.isClosed}`}
              aria-hidden={!isLooksOpen}
            >
              <div className={styles.reportSectionContentInner}>
                <div className={styles.reportSectionList}>
                  {isSharedLoading ? (
                    <div className="flex-center py-4">
                      <div className="spinner" />
                    </div>
                  ) : sortedLooks.length === 0 ? (
                    <div className={`${styles.reportItemBtn} text-muted italic`}>{i18n._(ReportViewerText.NO_LOOKS)}</div>
                  ) : (
                    sortedLooks.map((l) => {
                      const isSelected =
                        selectedReport?.type === 'look' && selectedReport?.id === l.id
                      return (
                        <ReportItemRow
                          key={`look-${l.id}`}
                          id={l.id}
                          title={l.title}
                          type="look"
                          isSelected={isSelected}
                          isDeleting={deletingId === l.id}
                          {...getRowShareProps({ type: 'look', id: l.id, title: l.title, folderId: l.folderId })}
                          onSelect={() =>
                            handleSelectReport({ type: 'look', id: l.id, title: l.title })
                          }
                        />
                      )
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
            </>
          ) : (
            <>
              {renderGroupSection(
                i18n._(ReportViewerText.SECTION_GROUP_DASHBOARDS),
                i18n._(ReportViewerText.NO_GROUP_DASHBOARDS),
                'dashboard',
                sortedGroupDashboards,
                isGroupDashboardsOpen,
                () => setIsGroupDashboardsOpen(!isGroupDashboardsOpen)
              )}
              {renderGroupSection(
                i18n._(ReportViewerText.SECTION_GROUP_LOOKS),
                i18n._(ReportViewerText.NO_GROUP_LOOKS),
                'look',
                sortedGroupLooks,
                isGroupLooksOpen,
                () => setIsGroupLooksOpen(!isGroupLooksOpen)
              )}
              {createReportButton}
            </>
          )}
          </div>
        </div>

        {/* Refresh Folders Footer */}
        <div className={styles.reportViewerFooter}>
          <button
            onClick={() => Promise.all([refetchShared(), refetchPersonal(), refetchGroup()])}
            disabled={isPersonalRefetching || isSharedRefetching || isGroupRefetching}
            className={styles.reportRefreshBtn}
          >
            <RefreshCw size={12} className={`${styles.refreshIcon} ${isPersonalRefetching || isSharedRefetching || isGroupRefetching ? styles.spinning : ''}`} />
            <span>{i18n._(ReportViewerText.REFRESH_FOLDERS)}</span>
          </button>
        </div>
        </SourceHighlighter>
      </div>

      {/* Right Content / iFrame Viewer Column */}
      <div className={styles.reportViewerContent}>
        {!selectedReport ? (
          (search.dashboard !== undefined || search.look !== undefined || search.explore !== undefined) &&
          (isSharedLoading || isPersonalLoading || isGroupLoading) ? (
            <div className="flex-center h-full w-full">
              <div className="spinner" />
            </div>
          ) : (
            /* Initial Screenshot Placeholder State */
            <div className={styles.reportViewerPlaceholder}>
              <span className={styles.reportViewerPlaceholderText}>
                {i18n._(ReportViewerText.SELECT_PLACEHOLDER)}
              </span>
            </div>
          )
        ) : (
          /* Active Embed iFrame Container */
          <div className={styles.reportViewerActiveCard}>
            <div className={styles.mobileBackBar}>
              <button
                type="button"
                onClick={() => {
                  setSelectedReport(null)
                  navigate({ search: emptyTabSearch() })
                }}
                className={styles.mobileBackBtn}
              >
                <ArrowLeft size={14} />
                <span>{i18n._(ReportViewerText.BACK_TO_REPORTS)}</span>
              </button>
              <span className={styles.mobileReportTitle}>{selectedReport.title}</span>
            </div>
            {selectedReport.type !== 'data_app' && (
              <div className={styles.reportViewerActiveHeader}>
                <div className={styles.reportViewerActiveTitleGroup}>
                  <span className={styles.reportBadge}>
                    {selectedReport.type === 'url'
                      ? i18n._(ReportViewerText.BADGE_REPORT)
                      : selectedReport.type}
                  </span>
                  <h3 className={styles.reportActiveTitle}>{selectedReport.title}</h3>
                </div>
                <button
                  onClick={() => handleSelectReport(selectedReport, true)}
                  className={styles.reportReloadBtn}
                  title={i18n._(ReportViewerText.RELOAD_TITLE)}
                >
                  <RotateCw size={12} />
                  <span>{i18n._(ReportViewerText.RELOAD_BTN)}</span>
                </button>
              </div>
            )}
            <div className={styles.reportViewerIframeWrapper}>
              {selectedReport.type === 'data_app' ? (
                <DataAppEmbedFrame reportId={selectedReport.id} embedTheme={embedTheme} />
              ) : (
                <EmbedPlaceholder style={{ flexGrow: 1, minHeight: 0, width: '100%', display: 'flex', flexDirection: 'column' }} />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

interface ReportItemRowProps {
  id: string
  title: string
  type: 'dashboard' | 'data_app' | 'look'
  isSelected: boolean
  isDeleting: boolean
  isSharing?: boolean
  shareAction?: ShareToGroupAction
  shareLabel?: string
  onShareToGroup?: (e: React.MouseEvent) => void
  onSelect: () => void
  onDelete?: (e: React.MouseEvent) => void
}

function ReportItemRow({
  title,
  type,
  isSelected,
  isDeleting,
  isSharing = false,
  shareAction,
  shareLabel,
  onShareToGroup,
  onSelect,
  onDelete,
}: ReportItemRowProps) {
  const isBusy = isDeleting || isSharing
  return (
    <div className={`${styles.reportItemRow} ${isSelected ? styles.selected : ''} ${isBusy ? styles.isBusy : ''}`}>
      <button
        onClick={onSelect}
        className={styles.reportItemMainBtn}
        title={title}
      >
        {type === 'data_app' ? (
          <Sparkles size={14} className="shrink-0" />
        ) : type === 'dashboard' ? (
          <LayoutDashboard size={14} className="shrink-0" />
        ) : (
          <FileBarChart size={14} className="shrink-0" />
        )}
        <span className={styles.reportItemLabel}>{title}</span>
      </button>
      {(onShareToGroup || onDelete) && (
        <div className={styles.reportItemActions}>
          {onShareToGroup && shareLabel && (
            <button
              type="button"
              onClick={onShareToGroup}
              disabled={isBusy}
              className={styles.reportItemShareBtn}
              title={shareLabel}
              aria-label={shareLabel}
            >
              {isSharing ? (
                <RefreshCw size={13} className={`${styles.refreshIcon} ${styles.spinning}`} />
              ) : shareAction === 'move' ? (
                <FolderInput size={13} />
              ) : (
                <Copy size={13} />
              )}
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              disabled={isBusy}
              className={styles.reportItemDeleteBtn}
              title={`Delete ${type}`}
              aria-label={`Delete ${type}`}
            >
              {isDeleting ? (
                <RefreshCw size={13} className={`${styles.refreshIcon} ${styles.spinning}`} />
              ) : (
                <Trash2 size={13} />
              )}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
