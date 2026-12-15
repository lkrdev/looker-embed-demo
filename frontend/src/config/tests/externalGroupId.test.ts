import { describe, expect, it } from 'vitest'
import { getRoleUserObject } from '../constants'

describe('getRoleUserObject external_group_id', () => {
  it('sets trimmed brand as-is when falling back and preserves hydrated value', () => {
    const fallbackObj = getRoleUserObject('advanced', undefined, 'English', "  Levi's  ")
    expect(fallbackObj.external_group_id).toBe("Levi's")
    expect(fallbackObj.group_ids).toEqual(['8'])

    const hydratedObj = getRoleUserObject(
      'advanced',
      { looker_user: { looker_user_id: '42', external_group_id: 'Allegra K' } },
      'English',
      'Allegra K'
    )
    expect(hydratedObj.external_group_id).toBe('Allegra K')
  })
})
