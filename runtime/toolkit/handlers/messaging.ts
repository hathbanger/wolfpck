import { broker } from '../host.ts'
import type { ToolHandler } from './index.ts'
import {
  connectedMessageResult,
  connectionResolution,
  connectionTarget,
  type ConnectionScope,
} from '../../connected-message-contract.ts'
import { currentTelegramOwner, manageTelegramGuest } from '../../telegram-guest-access.ts'
import { telegramTaskScope } from '../../telegram-owner.ts'
import { ownerConnectedPacks, chiefConnectedPacks, chiefStaff, chiefNativeX } from '../../command-center.ts'
import { scrub, KitError } from '../contracts.ts'
import { connectedDeliveryRequests, access, type InvokeState } from '../host.ts'

async function telegramGuestAccessTool(inv: InvokeState) {
  const { p, c, a, result } = inv
  const guest = manageTelegramGuest(p, c, a as Parameters<typeof manageTelegramGuest>[2])
  result.data = guest
  result.summary =
    a.action === 'enable'
      ? 'Enabled Telegram guest access for ' + guest.agent + '.'
      : guest.handleKnown === false
        ? 'This Telegram handle has no unique match in ' + guest.agent + '’s admitted messages.'
        : guest.allowed
          ? 'Verified Telegram access to ' + guest.agent + ' at the ' + guest.level + ' level.'
          : 'This account has no guest access to ' + guest.agent + '.'
}

async function connectionsSendTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, signal, result, tool: t } = inv
  if (c.explicitNativeX) {
    if (!c.chiefStaff || a.action !== 'send' || a.text !== undefined)
      throw new KitError('denied', 'Use the assigned Native X route. No alternate provider was contacted.')
    if (!broker) throw new KitError('setup_required', 'Send the request from Chief’s chat in the Wolfpack Mac app.')
    const guard = () => {
      signal.throwIfAborted()
      access(p, c, t)
    }
    const desktop = broker
    const assigned = await chiefNativeX(
      p,
      c,
      async (binding) => {
        const reply = await desktop('desktopApp', { action: 'attestChiefNativeX', binding }, signal)
        if (reply?.outcome !== 'ok')
          throw new KitError(
            'denied',
            'The original Chief Mac composer is not live or its access was reset. No Native X assignment was created.',
          )
      },
      guard,
    )
    result.data = assigned
    result.summary =
      'Tracked Native X assignment for ' + assigned.agent + ' in the owning Pack; no message sent by Chief.'
    return 'settled'
  }
  const task = p.one('select task from segments where id=? and thread=?', c.run, c.session).task
  const ownerTelegram = telegramTaskScope(p, c.root)
  const requests = connectedDeliveryRequests(
    p,
    task,
    c.session,
    !!c.chiefStaff,
    !!ownerTelegram && currentTelegramOwner(p, ownerTelegram),
    !!c.scheduled,
  )
  const request = a.recipient
    ? requests.find((value) => value.recipient.toLowerCase() === a.recipient.toLowerCase())
    : requests.length === 1
      ? requests[0]
      : undefined
  if (!request)
    throw new KitError(
      'denied',
      requests.length
        ? 'Select an exact authorized recipient: ' + requests.map((value) => value.recipient).join(', ')
        : 'Ask directly to send a message to the named contact through a connected channel or Pack agent.',
    )
  const contextual = 'contextualLink' in request
  if (!request.literal && !request.canCompose)
    throw new KitError(
      'denied',
      contextual
        ? 'No unique, available Page link was verified in this chat for the original self-DM request and its clarification.'
        : 'Ask the owner what they want to say before sending.',
    )
  const packs = (
    contextual
      ? [p]
      : c.chiefStaff
        ? chiefConnectedPacks(p, c)
        : request.via && request.channel
          ? ownerConnectedPacks(p)
          : [p]
  ).filter(
    (pack) =>
      !pack.rows("select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send'")
        .length,
  )
  const scopes: ConnectionScope[] = packs.flatMap((pack) => {
    if (!request.via) return [{ pack: pack.id }]
    const match = request.via.toLowerCase()
    if (pack.one('select name from pack').name.toLowerCase() === match) return [{ pack: pack.id }]
    return pack
      .rows(
        `select a.id member,h.id thread from app_threads h join active_agents a on a.id=h.owner
          where h.peer is null and lower(a.name)=? and not exists(select 1 from groups where id=h.id) order by h.id`,
        match,
      )
      .map(({ member, thread }) => ({ pack: pack.id, member, thread }))
  })
  if (!scopes.length)
    throw new KitError('denied', 'The named agent or Pack is outside this request’s connection scope.')
  scopes.sort((a, b) => a.pack.localeCompare(b.pack) || (a.thread ?? '').localeCompare(b.thread ?? ''))
  const selector = { origin: request.origin, scopes, channel: request.channel, recipient: request.recipient }
  access(p, c, t)
  if (!broker) throw new KitError('failed', 'The connected messaging broker is unavailable.')
  p.db.exec('create table if not exists connected_delivery_targets(id text primary key,target text not null)')
  const saved = p.rows('select target from connected_delivery_targets where id=?', request.binding)[0]
  const pinned = request.target ?? (saved && connectionTarget.parse(JSON.parse(saved.target)))
  const resolved =
    pinned && a.action !== 'context'
      ? { target: pinned, context: request.context, reason: undefined }
      : connectionResolution.parse(await broker('connectedMessageResolve', selector, signal))
  if (!resolved.target) throw new KitError('failed', resolved.reason ?? 'The connected conversation is unavailable.')
  access(p, c, t)
  // Re-read the owner occurrence and target grant after the asynchronous lookup.
  if (
    !connectedDeliveryRequests(
      p,
      task,
      c.session,
      !!c.chiefStaff,
      !!ownerTelegram && currentTelegramOwner(p, ownerTelegram),
      !!c.scheduled,
    ).some((value) => value.origin === request.origin)
  )
    throw new KitError('denied', 'The owner’s contact or schedule authorization is no longer active.')
  // Pin the verified account before crossing the provider boundary. Concurrent
  // attempts must use the same verified account, including on later ticks.
  p.run(
    'insert or ignore into connected_delivery_targets values(?,?)',
    request.binding,
    JSON.stringify(resolved.target),
  )
  const target = connectionTarget.parse(
    JSON.parse(p.one('select target from connected_delivery_targets where id=?', request.binding).target),
  )
  if (JSON.stringify(target) !== JSON.stringify(resolved.target))
    throw new KitError('stale', 'A different verified conversation was already bound to this owner request.')
  const binding = target.scope
  const pack = packs.find((pack) => pack.id === binding.pack)
  const agent =
    binding.member ??
    (binding.thread &&
      pack?.rows('select owner from app_threads where id=? and peer is null', binding.thread)[0]?.owner)
  if (
    !pack ||
    !agent ||
    !pack.rows('select 1 from active_agents where id=?', agent).length ||
    pack.rows(
      "select 1 from pack where paused=1 union all select 1 from kit_disabled where tool='connections.send' union all select 1 from kit_denials where resource='connections.send' and member=?",
      agent,
    ).length
  )
    throw new KitError('denied', 'The connected Pack agent is unavailable to send this message.')
  if (c.chiefStaff) {
    const dispatched = chiefStaff(
      p,
      c,
      {
        action: 'dispatch',
        pack: pack.id,
        member: agent,
        request:
          'Handle the owner’s contact request as yourself in the connected conversation.' +
          (requests.length > 1 ? ' Recipient: ' + request.recipient : ''),
        criteria:
          'Use the contact’s context and the owner’s request. Send once and report the provider receipt or the concrete blocker.',
      },
      {
        origin: request.origin,
        recipient: request.recipient,
        target: resolved.target,
        literal: request.literal,
        canCompose: request.canCompose,
        context: resolved.context && scrub(resolved.context),
        deliveryGroup: request.deliveryGroup,
      },
    )
    if (!('assignment' in dispatched))
      throw new KitError('failed', 'Chief could not queue the connected messaging assignment.')
    const { assignment, task: assignedTask, thread, agent: agentName } = dispatched
    result.data = {
      state: 'assigned',
      receipt: assignment,
      pack: pack.id,
      task: assignedTask,
      thread,
      agent: agentName,
    }
    result.summary = 'Assigned to ' + agentName + ' to compose and send through their connected conversation.'
    return 'settled'
  }
  if (a.action === 'context') {
    const context = c.privateAccess && pack === p && agent === c.member ? resolved.context : undefined
    if (context)
      p.run(
        "update segments set manifest=json_set(manifest,'$.privatePeerReply',1,'$.heldMessage',1) where id=?",
        c.run,
      )
    result.data = { state: 'ready', context: context && scrub(context) }
    result.summary = 'The destination conversation is ready.'
    return 'settled'
  }
  const text = request.literal ?? a.text
  if (!text || text.length > 3500 || scrub(text) !== text)
    throw new KitError('denied', 'Supply a message of at most 3,500 characters without credential material.')
  const delivered = connectedMessageResult.parse(
    await broker(
      'connectedMessageSend',
      {
        ...selector,
        text,
        target,
        deliveryGroup: request.deliveryGroup,
        authorization: {
          pack: p.id,
          task,
          thread: c.session,
          run: c.run,
          epoch: p.one('select epoch from tasks where id=?', task).epoch,
        },
      },
      signal,
    ),
  )
  result.data = delivered
  if (delivered.state !== 'sent') result.outcome = 'failed'
  result.summary =
    delivered.state === 'sent'
      ? (delivered.reason ?? 'The connected provider confirmed delivery.')
      : delivered.state === 'unconfirmed'
        ? 'Delivery is unconfirmed. Check the recipient conversation before trying again.'
        : delivered.state === 'rejected'
          ? 'The connected provider rejected the message.'
          : (delivered.reason ?? 'The connected conversation is unavailable.')
}

async function slackAlertWatchTool(inv: InvokeState) {
  const { p, a, signal, result } = inv
  if (!broker) throw new KitError('setup_required', 'The Pack’s Slack connector is unavailable.')
  const receipt = await broker('slackAlertWatch', { pack: p.id, action: a.action }, signal)
  if (receipt.failure) throw new KitError('failed', receipt.failure)
  result.data = receipt
  result.summary =
    receipt.channel +
    ' alert watch is ' +
    (receipt.paused ? 'paused: no reactions or replies on new alerts' : 'running')
}

export const messagingHandlers = {
  'telegram.guest_access': telegramGuestAccessTool,
  'connections.send': connectionsSendTool,
  'slack.alert_watch': slackAlertWatchTool,
} satisfies Record<string, ToolHandler>
