import { useLeftMenuLayout } from '../LeftMenuResize'

export function useMenus() {
  const leftMenus = useLeftMenuLayout()
  return { leftMenus }
}

export type MenusState = ReturnType<typeof useMenus>
