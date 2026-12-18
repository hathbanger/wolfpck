const dropSelector = '.rail-agent[data-file-thread]'

export function sidebarFileThread(target: EventTarget | null) {
  return (target as Element | null)?.closest?.<HTMLElement>(dropSelector)?.dataset.fileThread
}

export function sidebarFileTargetAfterLeave(
  current: string | undefined,
  leaving: EventTarget | null,
  entering: EventTarget | null,
) {
  // The new target can be entered before the old target is left.
  return current === sidebarFileThread(leaving) && current !== sidebarFileThread(entering)
    ? undefined
    : current
}
