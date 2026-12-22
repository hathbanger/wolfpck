import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useState } from 'react'
import { Button } from './Button'
import { ModelPicker, type ModelSelection, sourceName } from './ModelPicker'
import type { Row } from './cards'

const classes = [
  ['report-draft','Report drafts'], ['triage-draft','Triage drafts'], ['routine-read','Routine analysis'],
  ['coordination-draft','Coordination drafts'], ['research-draft','Research drafts'],
  ['review-draft','Review drafts'], ['support-draft','Support drafts'],
]
const included = ['vercel-token-pass','codex-account','claude-code','antigravity','ollama','codex-local']
const same = (a:ModelSelection,b:ModelSelection) => a.provider===b.provider && a.model===b.model && a.effort===b.effort
type Policy = {primary:ModelSelection; taskClass:string; candidates:ModelSelection[]; automaticCandidates:boolean; minimumCases:number; canaryPercent:number; maximumTailRatio:number; maximumCostRatio?:number}

export function ModelPlacementSetting({pack,agent,current,data,act}:{pack:string;agent:Row;current:ModelSelection;data:PackSnapshotView;act:(action:string,args:Row)=>Promise<any>}) {
  const stored=data.modelPlacement?.[agent.id] as Policy|undefined
  const active=stored&&same(stored.primary,current)?stored:undefined
  const [taskClass,setTaskClass]=useState(active?.taskClass??'routine-read')
  const [automaticCandidates,setAutomaticCandidates]=useState(active?.automaticCandidates??false)
  const [minimumCases,setMinimumCases]=useState(active?.minimumCases??30)
  const [canaryPercent,setCanaryPercent]=useState(active?.canaryPercent??20)
  const [maximumTailRatio,setMaximumTailRatio]=useState(active?.maximumTailRatio??1.25)
  const [maximumCostRatio,setMaximumCostRatio]=useState(active?.maximumCostRatio?.toString()??'')
  const [choosing,setChoosing]=useState(false)
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const grants=data.grants??[]
  const available=included.filter(provider=>provider!=='vercel-token-pass'||grants.some((g:Row)=>g.member===agent.id&&g.scope===provider&&g.enabled))
  const latest=(data.modelPlacementReceipts??[]).find((row:Row)=>row.member===agent.id)
  const policy=(candidates:ModelSelection[]):Policy=>({primary:current,taskClass,candidates,automaticCandidates,minimumCases,canaryPercent,maximumTailRatio,
    ...(maximumCostRatio!==''&&{maximumCostRatio:Number(maximumCostRatio)})})
  async function save(next:Policy|null) {
    setSaving(true);setError('')
    try { if(await act('modelPlacementSet',{pack,member:agent.id,policy:next})===false) throw Error('Could not save model placement.') }
    catch(e){setError((e as Error).message);throw e}
    finally{setSaving(false)}
  }
  if(!included.includes(current.provider)) return null
  return <section className="pack-management-card">
    <details>
      <summary>Automatic model placement {active?'· On':'· Off'}</summary>
      <p>Use Gauge’s matched evaluations for matching read-only tracked work. The current work model handles other work and recovers failed candidate tasks.</p>
      {stored&&!active&&<p>The saved policy applies to {stored.primary.model}. Select candidates for the current model.</p>}
      <label>Task class <select aria-label="Task class" value={taskClass} onChange={event=>setTaskClass(event.target.value)}>{classes.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <label className="placement-toggle"><input type="checkbox" checked={automaticCandidates} onChange={event=>setAutomaticCandidates(event.target.checked)}/> Use qualified models from connected subscriptions</label>
      <label>Minimum matched cases <input type="number" min={2} max={100} value={minimumCases} onChange={event=>setMinimumCases(Number(event.target.value))}/></label>
      <label>Canary share (%) <input type="number" min={0} max={100} value={canaryPercent} onChange={event=>setCanaryPercent(Number(event.target.value))}/></label>
      <label>Maximum tail latency ratio <input type="number" min={1} max={5} step={0.05} value={maximumTailRatio} onChange={event=>setMaximumTailRatio(Number(event.target.value))}/></label>
      <label>Maximum matched cost ratio (optional) <input type="number" min={0.01} max={5} step={0.05} value={maximumCostRatio} onChange={event=>setMaximumCostRatio(event.target.value)}/></label>
      {(active?.candidates??[]).map(binding=><div key={`${binding.provider}:${binding.model}:${binding.effort??''}`} className="details-link">
        <span>{sourceName(binding.provider)} · {binding.model}</span>
        <button aria-label={`Remove ${binding.model} from automatic placement`} disabled={saving} onClick={()=>{
          const candidates=active!.candidates.filter(candidate=>!same(candidate,binding))
          void save(candidates.length||automaticCandidates?policy(candidates):null).catch(()=>{})
        }}>Remove</button>
      </div>)}
      <Button disabled={saving||(active?.candidates.length??0)>=5||!available.length} onClick={()=>setChoosing(true)}>Add candidate</Button>
      {(active||automaticCandidates)&&<Button disabled={saving||!automaticCandidates&&!active?.candidates.length} onClick={()=>void save(policy(active?.candidates??[])).catch(()=>{})}>{active?'Save placement':'Enable placement'}</Button>}
      {stored&&<Button disabled={saving} onClick={()=>void save(null).catch(()=>{})}>Turn off placement</Button>}
      {latest&&<p>Last decision: {String(latest.decision)}{latest.fallback?` · ${latest.fallback.model}`:latest.candidate?` · ${latest.candidate.model}`:''} · {String(latest.reason).replaceAll('-',' ')}</p>}
      {error&&<p role="alert">{error}</p>}
    </details>
    {choosing&&<ModelPicker pack={pack} agent={agent} active={current} initial={{provider:available[0],model:''}}
      allowedProviders={available} purpose="Choose an automatic placement candidate" grants={grants}
      close={()=>setChoosing(false)} connect={async()=>{throw Error('Connect this subscription for the agent first.')}}
      apply={async binding=>{await save(policy([...(active?.candidates??[]),binding]));setChoosing(false)}}/>}
  </section>
}
