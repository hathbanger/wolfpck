import { ChevronDown, ChevronRight, Terminal } from 'lucide-react'
import { operatorLaneSummary, type OperatorRun } from './operator-lane'

export function OperatorLane({ run, open, toggle }: { run: OperatorRun; open: boolean; toggle: () => void }) {
  return (
    <div className="operator-lane">
      <button type="button" className="activity" aria-expanded={open} onClick={toggle}
        title={`${open ? 'Hide' : 'Show'} ${run.work ? 'work' : 'operator'} updates`}>
        <Terminal size={14} aria-hidden="true" />
        {operatorLaneSummary(run)}
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
      </button>
    </div>
  )
}
