import { describe, expect, it, vi } from 'vitest'
import {
  extractLookerErrorMessage,
  fetchGroupReports,
  getShareToGroupAction,
  shareReportToGroupFolder,
} from '../useFolderReports'

describe('getShareToGroupAction', () => {
  it('returns move when the item belongs to the personal folder and copy otherwise', () => {
    expect(getShareToGroupAction('500', '500')).toBe('move')
    expect(getShareToGroupAction('12542', '500')).toBe('copy')
    expect(getShareToGroupAction(null, '500')).toBe('copy')
    expect(getShareToGroupAction('500', null)).toBe('copy')
  })
})

describe('extractLookerErrorMessage', () => {
  it('prefers detailed validation error messages over generic Validation Failed', () => {
    const err = {
      message: 'Validation Failed',
      errors: [
        {
          field: 'title',
          code: 'already_exists',
          message: 'Dashboard with this title already exists.',
        },
      ],
    }
    expect(extractLookerErrorMessage(err, 'fallback')).toBe(
      'Dashboard with this title already exists.'
    )
  })

  it('falls back to error.message or fallback string', () => {
    expect(extractLookerErrorMessage({ message: 'Forbidden' }, 'fallback')).toBe('Forbidden')
    expect(extractLookerErrorMessage(new Error('Network down'), 'fallback')).toBe('Network down')
    expect(extractLookerErrorMessage(null, 'fallback')).toBe('fallback')
  })
})

describe('shareReportToGroupFolder', () => {
  const makeSdk = () => ({
    move_dashboard: vi.fn(),
    copy_dashboard: vi.fn(),
    import_lookml_dashboard: vi.fn(),
    move_look: vi.fn(),
    copy_look: vi.fn(),
  })

  it('moves personal dashboards and looks into the target group folder', async () => {
    const sdk = makeSdk()
    sdk.move_dashboard.mockResolvedValue({
      ok: true,
      value: { id: '71', slug: 'slug71', title: 'My Board', folder_id: '900' },
    })
    sdk.move_look.mockResolvedValue({
      ok: true,
      value: { id: '82', title: 'My Look', folder_id: '900' },
    })

    const dashRes = await shareReportToGroupFolder(sdk as any, {
      id: '71',
      type: 'dashboard',
      sourceFolderId: '500',
      personalFolderId: '500',
      targetGroupFolderId: '900',
    })
    expect(sdk.move_dashboard).toHaveBeenCalledWith('71', '900')
    expect(dashRes).toEqual({
      action: 'move',
      report: { id: '71', slug: 'slug71', title: 'My Board', folderId: '900' },
    })

    const lookRes = await shareReportToGroupFolder(sdk as any, {
      id: '82',
      type: 'look',
      sourceFolderId: '500',
      personalFolderId: '500',
      targetGroupFolderId: '900',
    })
    expect(sdk.move_look).toHaveBeenCalledWith('82', '900')
    expect(lookRes).toEqual({
      action: 'move',
      report: { id: '82', slug: null, title: 'My Look', folderId: '900' },
    })
  })

  it('copies shared UDDs, LookML dashboards, and looks using the matching Looker API endpoint', async () => {
    const sdk = makeSdk()
    sdk.copy_dashboard.mockResolvedValue({
      ok: true,
      value: { id: '101', slug: 's101', title: 'Shared UDD (copy)', folder_id: '900' },
    })
    sdk.import_lookml_dashboard.mockResolvedValue({
      ok: true,
      value: { id: '102', slug: 's102', title: 'Brand Overview', folder_id: '900' },
    })
    sdk.copy_look.mockResolvedValue({
      ok: true,
      value: { id: '103', title: 'Shared Look (copy)', folder_id: '900' },
    })

    const uddRes = await shareReportToGroupFolder(sdk as any, {
      id: '10',
      type: 'dashboard',
      sourceFolderId: '12542',
      personalFolderId: '500',
      targetGroupFolderId: '900',
    })
    expect(sdk.copy_dashboard).toHaveBeenCalledWith('10', '900')
    expect(uddRes.action).toBe('copy')
    expect(uddRes.report.id).toBe('101')

    const lookmlRes = await shareReportToGroupFolder(sdk as any, {
      id: 'embed_demo::brand_overview',
      type: 'dashboard',
      sourceFolderId: '12542',
      personalFolderId: '500',
      targetGroupFolderId: '900',
    })
    expect(sdk.import_lookml_dashboard).toHaveBeenCalledWith(
      'embed_demo::brand_overview',
      '900'
    )
    expect(lookmlRes.action).toBe('copy')
    expect(lookmlRes.report.id).toBe('102')

    const lookRes = await shareReportToGroupFolder(sdk as any, {
      id: '20',
      type: 'look',
      sourceFolderId: '12542',
      personalFolderId: '500',
      targetGroupFolderId: '900',
    })
    expect(sdk.copy_look).toHaveBeenCalledWith('20', '900')
    expect(lookRes.action).toBe('copy')
    expect(lookRes.report.id).toBe('103')
  })

  it('surfaces duplicate-title 422 validation errors cleanly', async () => {
    const sdk = makeSdk()
    sdk.import_lookml_dashboard.mockResolvedValue({
      ok: false,
      error: {
        message: 'Validation Failed',
        errors: [
          {
            field: 'title',
            code: 'already_exists',
            message: 'Dashboard with this title already exists.',
          },
        ],
      },
    })

    await expect(
      shareReportToGroupFolder(sdk as any, {
        id: 'embed_demo::brand_overview',
        type: 'dashboard',
        sourceFolderId: '12542',
        personalFolderId: '500',
        targetGroupFolderId: '900',
      })
    ).rejects.toThrow('Dashboard with this title already exists.')
  })
})

describe('fetchGroupReports', () => {
  it('lists embed_shared children, matches external_id, and loads dashboards and looks', async () => {
    const sdk = {
      folder_children: vi.fn().mockResolvedValue({
        ok: true,
        value: [
          { id: '999', name: 'Inheriting', external_id: '' },
          { id: '115980', name: 'Other', external_id: 'Columbia' },
          { id: '115981', name: "Levi's", external_id: "Levi's" },
        ],
      }),
      folder_dashboards: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ id: '182', slug: 's182', title: 'cool', folder_id: '115981' }],
      }),
      folder_looks: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ id: '19', title: 'team look', folder_id: '115981' }],
      }),
    }

    const res = await fetchGroupReports(sdk as any, "  Levi's  ")
    expect(sdk.folder_children).toHaveBeenCalledWith({
      folder_id: 'embed_shared',
      fields: 'id,name,external_id',
    })
    expect(sdk.folder_dashboards).toHaveBeenCalledWith('115981', 'id,slug,title,description,folder_id')
    expect(res).toEqual({
      folderId: '115981',
      folderName: "Levi's",
      dashboards: [{ id: '182', slug: 's182', title: 'cool', folderId: '115981' }],
      looks: [{ id: '19', slug: null, title: 'team look', folderId: '115981' }],
    })
  })

  it('ignores folders without external_id and returns empty when embed_shared has none', async () => {
    const sdk = {
      folder_children: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ id: '999', name: 'Inheriting', external_id: '' }],
      }),
      folder_dashboards: vi.fn(),
      folder_looks: vi.fn(),
    }

    const res = await fetchGroupReports(sdk as any, "Levi's")
    expect(res).toEqual({ folderId: null, folderName: null, dashboards: [], looks: [] })
    expect(sdk.folder_dashboards).not.toHaveBeenCalled()
  })
})
