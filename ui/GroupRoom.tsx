import { lazy, useEffect, useRef, useState } from 'react'
import { ChevronRight, UserPlus, X } from 'lucide-react'
import { Dialog, Face } from './Chrome'
import { Button } from './Button'
import { RightSidebar } from './RightSidebar'
import { CopyInvitation } from './CopyInvitation'
import { GroupChatIcon } from './GroupChatIcon'
import { iconLabel } from './PackIcon'
import type { GroupAppearance } from './sidebar-group-chats'
import type { Row } from './cards'

import { LoadGuard } from './LoadGuard'

const PackIconPicker = lazy(() => import('./PackIconPicker'))

type Act = (op: string, args?: Row) => Promise<unknown>

export type FormatOption = { id: string; label: string; hint: string }

const fallbackFormats: FormatOption[] = [{ id: 'open', label: 'Open floor', hint: 'Open floor: the coordinator answers each message. Start a message with @Name to ask one member.' }]

const trustOptions = [
  { id: 'lead', label: 'Lead', hint: 'What they say goes. Members carry out their direction within this chat.' },
  { id: 'advisor', label: 'Advisor', hint: 'Picky but permissive. Members dig into each idea and build it if it’s best for the product.' },
  { id: 'source', label: 'Source', hint: 'Information only. Members ask questions and take no action on their say-so.' },
] as const

const disclosureOptions = [
  { id: 'guarded', label: 'Guarded', hint: 'Helpful, but only shares what’s public. No internal code, docs or secret sauce.' },
  { id: 'open', label: 'Open', hint: 'Members share code, docs and context as they would with you.' },
] as const

const label = (options: readonly { id: string; label: string }[], id: string) => options.find((o) => o.id === id)?.label ?? id

export function GroupRoomDetails({
  title, members, coordinator, model, changeModel, editable, canInvite, act, thread, format, formats, hint, guests, appearance, remove, error, close,
}: {
  title: string; members: Row[]; coordinator?: string; model?: string; changeModel?: () => void;
  editable: boolean; canInvite: boolean; act: Act; thread: string; format: string; formats?: FormatOption[]; hint?: string; guests: Row[]; appearance?: GroupAppearance;
  remove?: () => Promise<unknown>; error?: string; close: () => void;
}) {
  const dismiss = useRef<HTMLButtonElement>(null)
  const [inviting, setInviting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  async function confirmRemove() {
    setBusy(true)
    try {
      if (await remove?.()) setRemoving(false)
    } finally {
      setBusy(false)
    }
  }
  const formatOptions = formats?.length ? formats : fallbackFormats
  const currentFormat = formatOptions.find((option) => option.id === format) ?? formatOptions[0]
  useEffect(() => dismiss.current?.focus({ preventScroll: true }), [])
  return (
    <RightSidebar className="group-room-details" label="Group details" close={close} defaultWidth={320}>
      <header>
        <div>
          <h2>Group settings</h2>
          <p>{title}</p>
        </div>
        <Button ref={dismiss} type="button" variant="ghost" onClick={close} aria-label="Close group details"><X size={17} /></Button>
      </header>
      <div className="group-room-detail-body">
        {editable && <GroupAppearanceSettings title={title} appearance={appearance}
          save={async (change) => !!await act('groupAppearance', { thread, ...change })} />}
        <section className="group-room-section" aria-labelledby="group-conversation-heading">
          <h3 id="group-conversation-heading">Conversation</h3>
          <label className="group-room-format">
            <span>Chat format</span>
            <select value={currentFormat.id} disabled={!editable} aria-describedby="group-format-hint"
              onChange={(e) => void act('groupFormat', { thread, format: e.target.value })}>
              {formatOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <p className="group-room-hint" id="group-format-hint">{hint ?? currentFormat.hint}</p>
          {model && (changeModel ? (
            <Button type="button" variant="ghost" className="group-room-model" onClick={changeModel} aria-label={'Change conversation model, ' + model}>
              <span>Model</span><strong>{model}</strong><ChevronRight size={14} aria-hidden="true" />
            </Button>
          ) : <div className="group-room-model"><span>Model</span><strong>{model}</strong></div>)}
        </section>
        <section className="group-room-section" aria-labelledby="group-participants-heading">
          <h3 id="group-participants-heading">Participants</h3>
          <ul className="group-room-members">
            {members.map((agent) => (
              <li key={agent.id}>
                <Face agent={agent} /><span>{agent.name}</span>
                {agent.id === coordinator && <small>Coordinator</small>}
              </li>
            ))}
          </ul>
        </section>
        {(canInvite || guests.length > 0) && <section className="group-room-section" aria-labelledby="group-guests-heading">
          <div className="group-room-section-heading">
            <h3 id="group-guests-heading">Outside agents</h3>
            {canInvite && <Button type="button" variant="outline" onClick={() => setInviting(true)} aria-label="Invite an outside agent">
              <UserPlus size={14} aria-hidden="true" /> Invite
            </Button>}
          </div>
          {guests.length > 0 && <ul className="group-room-guests">
            {guests.map((guest) => (
              <li key={guest.id} className="group-room-guest">
                <div>
                  <strong>{guest.name ?? guest.label}</strong>
                  <small>{guest.state === 'invited' ? 'Invited' : guest.status ?? label(trustOptions, guest.trust)} · {label(disclosureOptions, guest.disclosure)}</small>
                </div>
                {editable && <Button type="button" variant="ghost" aria-label={`Remove ${guest.name ?? guest.label}`}
                  onClick={() => void act('groupGuestEnd', { guest: guest.id })}><X size={14} /></Button>}
              </li>
            ))}
          </ul>}
        </section>}
        {remove && <section className="group-room-section">
          <Button type="button" variant="outline" onClick={() => setRemoving(true)}>Remove group chat…</Button>
        </section>}
      </div>
      {inviting && <GroupGuestInvite act={act} thread={thread} close={() => setInviting(false)} />}
      {removing && <Dialog label="Remove group chat" close={() => { if (!busy) setRemoving(false) }}>
        <div className="modal">
          <h2>Remove {title}?</h2>
          <p>The conversation is kept. You can restore it from the Group chats menu.</p>
          {guests.length > 0 && <p>Outside agents in this chat lose their seats.</p>}
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <Button autoFocus disabled={busy} onClick={() => setRemoving(false)}>Cancel</Button>
            <Button variant="default" disabled={busy} onClick={() => void confirmRemove()}>Remove group chat</Button>
          </div>
        </div>
      </Dialog>}
    </RightSidebar>
  )
}

function GroupAppearanceSettings({ title, appearance, save }: {
  title: string; appearance?: GroupAppearance; save: (change: GroupAppearance) => Promise<boolean>;
}) {
  const [choosing, setChoosing] = useState(false)
  const [pendingColor, setPendingColor] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const icon = appearance?.icon
  const color = pendingColor ?? appearance?.color ?? undefined

  async function apply(change: GroupAppearance) {
    setSaving(true)
    setError('')
    try {
      const saved = await save(change)
      if (!saved) setError('Appearance could not be saved. Try again.')
      else if ('color' in change) setPendingColor(null)
      return saved
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="group-room-section" aria-labelledby="group-appearance-heading">
      <h3 id="group-appearance-heading">Appearance</h3>
      <div className="group-room-appearance-row">
        <Button type="button" variant="outline" disabled={saving} onClick={() => setChoosing(true)} aria-label="Choose group icon">
          <GroupChatIcon appearance={{ icon, color }} size={18} />
          <span>{icon ? iconLabel(icon) : 'Choose icon'}</span>
        </Button>
        {icon && <Button type="button" variant="ghost" disabled={saving} onClick={() => void apply({ icon: null })}>Reset icon</Button>}
      </div>
      <div className="group-room-appearance-row">
        <label className="group-room-color">
          <input type="color" value={color ?? '#60748c'} disabled={saving} onChange={(e) => setPendingColor(e.target.value)} />
          <span>Icon color</span>
        </label>
        {pendingColor && pendingColor !== appearance?.color &&
          <Button type="button" variant="outline" disabled={saving} onClick={() => void apply({ color: pendingColor })}>Apply color</Button>}
        {(appearance?.color || pendingColor) && <Button type="button" variant="ghost" disabled={saving}
          onClick={() => appearance?.color ? void apply({ color: null }) : setPendingColor(null)}>Use theme color</Button>}
      </div>
      {error && <p className="group-room-hint" role="alert">{error}</p>}
      {choosing && <LoadGuard what="The icon picker" close={() => setChoosing(false)}><PackIconPicker
        current={icon} packName={title} heading="Choose a group icon" color={color}
        save={(name) => apply({ icon: name })} close={() => setChoosing(false)} /></LoadGuard>}
    </section>
  )
}

function Choice({ name, options, value, set }: { name: string; options: readonly { id: string; label: string; hint: string }[]; value: string; set: (v: string) => void }) {
  return (
    <fieldset className="group-room-choice">
      <legend>{name}</legend>
      {options.map((o) => (
        <label key={o.id} className={value === o.id ? 'selected' : ''}>
          <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => set(o.id)} />
          <b>{o.label}</b>
          <small>{o.hint}</small>
        </label>
      ))}
    </fieldset>
  )
}

function GroupGuestInvite({ act, thread, close }: { act: Act; thread: string; close: () => void }) {
  const [name, setName] = useState('')
  const [trust, setTrust] = useState('advisor')
  const [disclosure, setDisclosure] = useState('guarded')
  const [invite, setInvite] = useState<Row | null>(null)
  const invitationField = useRef<HTMLTextAreaElement>(null)
  const create = async () => {
    const made = (await act('groupGuestInvite', { thread, label: name.trim() || 'Outside agent', trust, disclosure })) as Row | boolean
    if (made && typeof made === 'object') setInvite(made)
  }
  return (
    <Dialog label="Invite an outside agent" close={close} className="council-invite-dialog">
      <div className="council-invite group-room-invite-dialog">
        <h2>Invite an outside agent</h2>
        {!invite ? (
          <>
            <p>Only TAP-verified agents can join. Each request must carry a valid TAP signature.</p>
            <label className="group-room-name">
              Name
              <input value={name} maxLength={40} placeholder="Outside agent" onChange={(e) => setName(e.target.value)} />
            </label>
            <Choice name="How members treat them" options={trustOptions} value={trust} set={setTrust} />
            <Choice name="What members share" options={disclosureOptions} value={disclosure} set={setDisclosure} />
            <div className="council-invite-actions">
              <Button variant="default" onClick={() => void create()}>
                Create invitation
              </Button>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
            </div>
          </>
        ) : invite.prompt ? (
          <>
            <p>
              Paste this into the agent’s session. The code works once and binds the seat to their TAP identity. Share it directly with that agent.
            </p>
            <textarea ref={invitationField} readOnly value={String(invite.prompt)} rows={14} aria-label="Invitation to paste" onFocus={(e) => e.target.select()} />
            <div className="council-invite-actions">
              <CopyInvitation text={String(invite.prompt)} field={invitationField} />
              <Button variant="ghost" onClick={close}>
                Done
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>This Wolfpack has no public HTTPS address, so outside agents can’t reach it yet. Start the server with a tunnel, then invite again.</p>
            <div className="council-invite-actions">
              <Button variant="ghost" onClick={() => void act('groupGuestEnd', { guest: invite.id }).then(close)}>
                Close
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
