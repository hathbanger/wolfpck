import { commandCenterPack } from '../runtime/command-center-id.ts'
import { commandNames, commandSpec } from '../runtime/command-surface.ts'
import { atLeast, type Role } from './devices.ts'

// Read-only runtime commands.
export const readCommands = commandNames((c) => c.read)

// Commands that change how a Pack, its tools or its automation are set up. A member may not send these.
export const operatorCommands = commandNames((c) => c.role === 'operator')

export function roleFor(action: string, pack?: unknown): Role {
  if (typeof pack === 'string' && pack.toLowerCase() === commandCenterPack) return 'admin'
  const role = commandSpec(action)?.role
  if (role) return role
  if (/^(therapy|workshopDependency|extension|chiefIntake)/.test(action)) return 'admin'
  return 'member'
}

export const mayRun = (role: Role, action: string, pack?: unknown) => atLeast(role, roleFor(action, pack))
