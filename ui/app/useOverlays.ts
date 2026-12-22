import { useRef, useState } from 'react'
import type { PackDraft } from '../EditPack'
import type { Row } from '../cards'

export function useOverlays() {
  const packDrafts = useRef(new Map<string, PackDraft>())
  const [pickerPack, setPickerPack] = useState('')
  const [decisionId, setDecisionId] = useState('')
  const [councilDetailsTab, setCouncilDetailsTab] = useState<'Setup' | 'Issue output'>('Setup')
  const consultCommand = useRef('')
  const [removing, setRemoving] = useState<Row | null>(null)
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const [consultDraft, setConsultDraft] = useState<Row | null>(null)
  const [keyChecks, setKeyChecks] = useState<Record<string, string>>({})
  const [reviewTask, setReviewTask] = useState('')
  const [palette, setPalette] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [uploads, setUploads] = useState<File[] | null>(null)
  const [verdict, setVerdict] = useState('')
  const [invite, setInvite] = useState<Row>()
  const [watchLinks, setWatchLinks] = useState('')
  return {
    setReviewTask,
    setPickerPack,
    setUploads,
    setPalette,
    palette,
    reviewTask,
    consultCommand,
    setConsultDraft,
    setCouncilDetailsTab,
    setInvite,
    decisionId,
    setDecisionId,
    removing,
    uploads,
    consultDraft,
    setRemoving,
    setVerdict,
    setWatchLinks,
    watchLinks,
    invite,
    verdict,
    packDrafts,
    keyChecks,
    setKeyChecks,
    councilDetailsTab,
    confirmingRemoval,
    setConfirmingRemoval,
    setInviting,
    inviting,
    pickerPack,
  }
}

export type OverlaysState = ReturnType<typeof useOverlays>
