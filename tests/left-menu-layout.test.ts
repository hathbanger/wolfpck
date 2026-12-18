import test from 'node:test'
import assert from 'node:assert/strict'
import { leftMenuBounds, leftMenuWidth, leftMenus } from '../ui/left-menu-layout.ts'

test('expanded menus independently clamp to a budget that leaves room for the workspace', () => {
  for (const viewport of [420, 770, 1000, 1240, 2000]) {
    const maximums = leftMenus.map(menu => {
      const { min, max } = leftMenuBounds(menu, viewport)
      assert(max > min)
      assert.equal(leftMenuWidth(menu, viewport, 0), min)
      assert.equal(leftMenuWidth(menu, viewport, 10_000), max)
      return max
    })
    assert(viewport - maximums[0] - maximums[1] >= Math.max(180, Math.ceil(viewport * 0.4)))
  }
})

test('a narrow viewport does not overwrite the preferred expanded widths', () => {
  const preferred = { packs: 202, chat: 240 }
  for (const menu of leftMenus) {
    assert.equal(leftMenuWidth(menu, 1240, preferred[menu]), preferred[menu])
    assert(leftMenuWidth(menu, 420, preferred[menu]) < preferred[menu])
    assert.equal(leftMenuWidth(menu, 1240, preferred[menu]), preferred[menu])
  }
})
