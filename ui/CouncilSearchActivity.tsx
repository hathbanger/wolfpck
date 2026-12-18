import { Search } from 'lucide-react'
import { Face } from './Chrome'
import { CodingResult } from './CodingTools'
import { displayTime } from './display-time'
import type { Row } from './cards'

export function CouncilSearchActivity({ pack, searches, member }: {
  pack: string
  searches: Row[]
  member: (id: string) => Row | undefined
}) {
  const participants = [...new Set<string>(searches.map(event => event.author))]
  const names = participants.map(id => member(id)?.name ?? 'Former agent')
  const structural = searches.filter(event => /^\d+ structural matches?$/.test(event.body.summary))
  const onlySearches = structural.length === searches.length
  const matching = structural.filter(event => !/^0 /.test(event.body.summary)).length
  const partial = searches.filter(event => event.body.outcome === 'partial').length
  return (
    <details id={searches[0].id} className="entry council-search-activity">
      <summary>
        <Search size={15} aria-hidden="true" />
        <span>{searches.length} {onlySearches ? (searches.length === 1 ? 'code search' : 'code searches') : (searches.length === 1 ? 'tool result' : 'tool results')}</span>
        <small>{[structural.length ? (matching ? matching + ' with matches' : 'No matches found') : '', partial ? partial + ' incomplete' : ''].filter(Boolean).join(' · ')}</small>
        <span className="council-search-faces" role="img" aria-label={names.join(', ')} title={names.join(', ')}>
          {participants.slice(0, 4).map(id => <Face key={id} agent={member(id)} />)}
        </span>
      </summary>
      <ol>
        {searches.map((event, index) => (
          <li id={index ? event.id : undefined} key={event.id}>
            <div>
              <Face agent={member(event.author)} />
              <strong>{member(event.author)?.name ?? 'Former agent'}</strong>
              {event.body.outcome === 'partial' && <span>Incomplete</span>}
              <time dateTime={new Date(event.at).toISOString()}>{displayTime(event.at)}</time>
            </div>
            <CodingResult pack={pack} member={event.author} id={event.body.id}
              label={event.body.summary === '1 structural matches' ? '1 structural match' : event.body.summary} />
          </li>
        ))}
      </ol>
    </details>
  )
}
