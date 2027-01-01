import { ArrowUpRight, CalendarClock, ChevronRight, GitMerge, MessageCircle, ScrollText } from 'lucide-react'
import type { OrchestrationReceipt, ReceiptTarget, UpcomingWork } from '../runtime/orchestration-receipts'
import './orchestration.css'

const icons = { routine: CalendarClock, merge: GitMerge, reply: MessageCircle, page: ScrollText }
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function ReceiptLine({ receipt, open, anchor = true }: { receipt: OrchestrationReceipt; open: (target: ReceiptTarget) => void; anchor?: boolean }) {
  const Icon = icons[receipt.kind]
  const target = receipt.target
  const content = <>
    <Icon size={14} aria-hidden="true" />
    <strong>{receipt.label}</strong>
    {receipt.detail && <span className="receipt-detail">{receipt.detail}</span>}
    {target && <ArrowUpRight size={13} aria-hidden="true" />}
  </>
  return <div className="orchestration-receipt" id={anchor ? receipt.id : undefined}>
    {target ? <button type="button" title={receipt.detail} onClick={() => open(target)}>{content}</button> : <span>{content}</span>}
  </div>
}

export function ReceiptGroup({ receipts, open }: { receipts: OrchestrationReceipt[]; open: (target: ReceiptTarget) => void }) {
  const pages=receipts[0].kind==='page'
  const Icon=pages?ScrollText:GitMerge
  return <details className="merge-receipts" id={receipts[0].id}>
    <summary><Icon size={14} aria-hidden="true" /> <strong>{pages?'Pages published':'Merge when ready'}</strong> <span>{receipts.length} {pages?'Pages':'updates'}</span></summary>
    <div>{receipts.map((receipt,index) => <ReceiptLine key={receipt.id} receipt={receipt} open={open} anchor={index !== 0}/>)}</div>
  </details>
}

export function UpNext({ next, open, paused }: { next: UpcomingWork; open: (target: ReceiptTarget) => void; paused: boolean }) {
  const target = next.target
  const due = next.due === undefined ? undefined : new Date(next.due)
  const content = <>
    <span className="up-next-label">{next.needsOwner ? 'Needs your answer' : 'Up next'}</span>
    <span className="up-next-copy">{next.label}</span>
    {!next.needsOwner && (paused ? <span>Pack paused</span> : due && Number.isFinite(due.getTime()) ? <time dateTime={due.toISOString()}>{time(due.getTime())}</time> : null)}
    {target && <ChevronRight size={14} aria-hidden="true" />}
  </>
  return <aside className="chat-up-next" aria-label="Up next">
    {target ? <button type="button" title={next.label} onClick={() => open(target)}>{content}</button> : <span>{content}</span>}
  </aside>
}
