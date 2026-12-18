import { z } from 'zod'

export const connectionChannel = z.enum(['telegram','slack'])
const sendText = z.string().trim().min(1).max(3500)
export const connectedMessageInput = {action:z.enum(['context','send']).optional(),text:sendText.optional(),recipient:z.string().trim().min(1).max(120).optional()}
export const connectedMessageResult = z.strictObject({
  state:z.enum(['sent','rejected','unconfirmed','unavailable','assigned','ready']),
  receipt:z.uuid().optional(),
  channel:connectionChannel.optional(),
  pack:z.uuid().optional(),
  reference:z.string().max(80).optional(),
  reason:z.string().max(400).optional(),
  task:z.uuid().optional(), thread:z.uuid().optional(), agent:z.string().max(120).optional(),
  context:z.string().max(4000).optional(),
})
export const connectionScope = z.strictObject({pack:z.uuid(),member:z.uuid().optional(),thread:z.uuid().optional()})
export const connectionSelector = z.strictObject({
  origin:z.uuid(), scopes:z.array(connectionScope).min(1),
  channel:connectionChannel.optional(), recipient:z.string().min(1).max(120),
})
export const connectionTarget = z.strictObject({
  channel:connectionChannel, identity:z.string().max(100), id:z.string().max(100), scope:connectionScope,
})
export const connectionResolution = z.strictObject({target:connectionTarget.optional(),context:z.string().max(4000).optional(),
  reason:z.string().max(400).optional()})
export const connectedAssignment = z.strictObject({
  origin:z.uuid(),recipient:z.string().min(1).max(120),target:connectionTarget,
  literal:z.string().max(3500).optional(), canCompose:z.boolean(),context:z.string().max(4000).optional(),deliveryGroup:z.uuid().optional(),
})
export const connectionAuthorization = z.strictObject({pack:z.uuid(),task:z.uuid(),thread:z.uuid(),run:z.uuid(),epoch:z.number().int().nonnegative()})
export const connectionRequest = connectionSelector.extend({text:sendText,target:connectionTarget.optional(),deliveryGroup:z.uuid().optional(),authorization:connectionAuthorization.optional()})
export type ConnectionRequest = z.infer<typeof connectionRequest>
export type ConnectionTarget = z.infer<typeof connectionTarget>
export type ConnectedAssignment = z.infer<typeof connectedAssignment>
export type ConnectionResult = z.infer<typeof connectedMessageResult>
export type ConnectionScope = z.infer<typeof connectionScope>
