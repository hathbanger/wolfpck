export function sidebarRole(role: string | null | undefined): string | undefined {
  const label = role?.trim()
  // Role can also contain full agent instructions. Do not excerpt them.
  return label && label.length <= 80 && !/[\r\n\u2028\u2029]/.test(label) ? label : undefined
}
