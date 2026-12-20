import { useState } from 'react'
import { ChevronRight, Clock, Sparkles } from 'lucide-react'
import { PeopleDirectory } from './PeopleDirectory'
import { factLabel, factValue } from './dossier-facts'
import './dossier-update.css'

type Fact = { kind: string; value: string }
type Body = { person: { id: string; name: string; created: boolean }; facts: Fact[]; pending: Fact[] }

const initials = (name: string) => (name.match(/\b\p{L}/gu) ?? ['?']).slice(0, 2).join('').toUpperCase()

export function DossierUpdate({ body }: { body: Body }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="dossier-update" onClick={() => setOpen(true)} aria-label={`Open ${body.person.name}’s dossier`}>
      <span className="dossier-avatar" aria-hidden="true">{initials(body.person.name)}</span>
      <span className="dossier-main">
        <span className="dossier-title"><Sparkles size={13} aria-hidden="true"/>
          {body.person.created ? `Started a dossier for ${body.person.name}` : `Updated ${body.person.name}’s dossier`}</span>
        <span className="dossier-facts">
          {body.facts.map(fact => <span key={fact.kind + fact.value} className="dossier-fact"><b>{factLabel(fact.kind)}</b>{factValue(fact)}</span>)}
          {body.pending.map(fact => <span key={'p' + fact.kind + fact.value} className="dossier-fact pending" title="Conflicts with something you said. Review it in People.">
            <Clock size={11} aria-hidden="true"/><b>{factLabel(fact.kind)}</b>{factValue(fact)}</span>)}
        </span>
      </span>
      <ChevronRight size={16} className="dossier-go" aria-hidden="true"/>
    </button>
    {open && <PeopleDirectory focus={body.person.id} close={() => setOpen(false)}/>}
  </>
}
