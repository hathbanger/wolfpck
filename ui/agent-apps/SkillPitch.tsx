import React from 'react'
import { BookOpen, GitCompareArrows, GitMerge, GitPullRequest, Send, MonitorCheck, ListChecks, ShieldAlert, ClipboardCheck, ChevronRight } from 'lucide-react'

const pitches = {
  'compare-pr-runner-baseline': [GitCompareArrows, 'Find out what broke the build', 'Compare the patch with its baseline before blaming the change.'],
  'coordinate-pr-conflict-repairs': [GitPullRequest, 'Untangle conflicting PRs', 'Coordinate one teammate’s repairs across overlapping pull requests.'],
  'dispatch-an-authorized-handoff': [Send, 'Hand off work without losing track', 'Route approved work to a teammate and keep ownership of the result.'],
  'dispatch-desktop-verification': [MonitorCheck, 'Get a second pair of eyes on desktop', 'Give a reviewer a repeatable check and track their visual verdict.'],
  'explain-an-open-issue-count': [ListChecks, 'Explain the backlog', 'Show why issues are still open when the count hasn’t moved.'],
  'explain-denied-pr-publication': [ShieldAlert, 'Find the next step after a blocked PR', 'Explain what stopped publication and where to go next.'],
  'handle-a-gated-pr-merge': [GitMerge, 'See what stands between a PR and merge', 'Track the outstanding requirements for each watched pull request.'],
  'review-execution': [ClipboardCheck, 'Turn a session into a lesson', 'Review completed work for a procedure worth reusing.'],
} as const

export function SkillPitch({name, description, status, version, loads, applied}: {name:string; description:string; status:string; version:number; loads:number; applied:number}) {
  const [Icon,title,pitch] = Object.hasOwn(pitches,name) ? pitches[name as keyof typeof pitches] : [BookOpen, name.replace(/[-_]/g,' ').replace(/^./,s=>s.toUpperCase()),description] as const
  return <summary className="skill-pitch"><span className="skill-glyph"><Icon size={18} aria-hidden="true" /></span><span className="skill-copy"><strong>{title}</strong><span>{pitch}</span><small>v{version} · {status} · {loads ? `${loads} ${loads===1?'load':'loads'} · ${applied} reported applied` : 'No loads yet'}</small></span><ChevronRight size={15} aria-hidden="true" /></summary>
}
