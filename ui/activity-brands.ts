import type { IconType } from 'react-icons'
import { FaSlack } from 'react-icons/fa6'
import {
  SiFlydotio,
  SiGithub,
  SiGmail,
  SiGooglechrome,
  SiLinear,
  SiNpm,
  SiSentry,
  SiTelegram,
  SiX,
} from 'react-icons/si'
import {
  AppWindow,
  BookOpen,
  Bot,
  Brain,
  CheckCheck,
  CircleDot,
  CircleHelp,
  Compass,
  Database,
  Eye,
  FileCode,
  Flag,
  FolderGit2,
  GitMerge,
  GitPullRequestArrow,
  GraduationCap,
  Hammer,
  Library,
  MessageCircle,
  MessageSquareQuote,
  Microscope,
  MonitorCheck,
  Newspaper,
  PencilLine,
  PlugZap,
  Radar,
  RotateCcw,
  Send,
  Siren,
  Sparkles,
  SquareTerminal,
  Users,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import type { StreamItem } from '../runtime/activity-stream'
import { moving, wentWrong } from './activity-rows'
import { taskFeedLabel } from './task-feed-activity'

type Brand = { icon: LucideIcon | IconType; color: string; words?: [doing: string, did: string] }

// Solid, saturated inks that hold white glyphs in both themes. One family of hues for each kind of work.
const ink = {
  merge: 'oklch(0.55 0.21 295)',
  pull: 'oklch(0.52 0.19 280)',
  issue: 'oklch(0.56 0.15 150)',
  write: 'oklch(0.6 0.17 45)',
  repo: 'oklch(0.53 0.17 255)',
  watch: 'oklch(0.62 0.13 85)',
  shell: 'oklch(0.5 0.1 195)',
  data: 'oklch(0.56 0.12 215)',
  skill: 'oklch(0.58 0.16 130)',
  team: 'oklch(0.6 0.16 60)',
  lab: 'oklch(0.5 0.13 170)',
  page: 'oklch(0.52 0.2 270)',
  memory: 'oklch(0.55 0.17 310)',
  trouble: 'oklch(0.58 0.21 28)',
  ask: 'oklch(0.64 0.13 80)',
  you: 'oklch(0.5 0.22 264)',
  done: 'oklch(0.56 0.17 148)',
  talk: 'oklch(0.58 0.11 230)',
}

const brands: Record<string, Brand> = {
  'github.pull_request': {
    icon: GitPullRequestArrow,
    color: ink.pull,
    words: ['working a pull request', 'worked a pull request'],
  },
  'github.pr': {
    icon: GitPullRequestArrow,
    color: ink.pull,
    words: ['working a pull request', 'worked a pull request'],
  },
  'github.issues': { icon: CircleDot, color: ink.issue, words: ['reading GitHub', 'read GitHub'] },
  'github.issue_update': { icon: PencilLine, color: ink.write, words: ['writing on GitHub', 'wrote on GitHub'] },
  'github.repository': { icon: FolderGit2, color: ink.repo, words: ['digging through a repo', 'dug through a repo'] },
  'github.watch': { icon: Eye, color: ink.watch, words: ['setting a watch', 'set a watch'] },
  github: { icon: SiGithub, color: ink.pull },
  computer: { icon: SquareTerminal, color: ink.shell, words: ['running a command', 'ran a command'] },
  'computer.chrome': { icon: SiGooglechrome, color: ink.issue },
  workspace: { icon: FileCode, color: ink.shell, words: ['editing code', 'edited code'] },
  code: { icon: FileCode, color: ink.shell },
  coding: { icon: FileCode, color: ink.shell },
  source: { icon: FileCode, color: ink.repo },
  pack: { icon: Database, color: ink.data, words: ['checking the Pack’s records', 'checked the Pack’s records'] },
  skills: { icon: Sparkles, color: ink.skill, words: ['using a skill', 'used a skill'] },
  'skills.propose': { icon: Sparkles, color: ink.skill, words: ['writing a new skill', 'wrote a new skill'] },
  workshop: { icon: Wrench, color: ink.write, words: ['tuning the wolves', 'tuned the wolves'] },
  sessions: { icon: Microscope, color: ink.lab, words: ['studying a past run', 'studied a past run'] },
  builders: { icon: Hammer, color: ink.write },
  team: { icon: Users, color: ink.team, words: ['briefing a teammate', 'briefed a teammate'] },
  chief: { icon: Compass, color: ink.you, words: ['directing the Packs', 'directed the Packs'] },
  work: { icon: Flag, color: ink.team, words: ['updating the job', 'updated the job'] },
  assignment: { icon: Flag, color: ink.team, words: ['reading the brief', 'read the brief'] },
  toolkit: { icon: PlugZap, color: ink.data, words: ['finding the right tool', 'found the right tool'] },
  apps: { icon: AppWindow, color: ink.page },
  pages: { icon: Newspaper, color: ink.page, words: ['opening Pages', 'opened Pages'] },
  'pages.publish': { icon: Newspaper, color: ink.page, words: ['publishing a Page', 'published a Page'] },
  knowledge: { icon: Library, color: ink.repo, words: ['searching the library', 'searched the library'] },
  memory: { icon: Brain, color: ink.memory, words: ['remembering', 'remembered something'] },
  project: { icon: BookOpen, color: ink.repo, words: ['getting its bearings', 'got its bearings'] },
  desktop: { icon: MonitorCheck, color: ink.lab },
  browser: { icon: MonitorCheck, color: ink.lab },
  flycode: { icon: SiFlydotio, color: ink.memory, words: ['building on Fly', 'built on Fly'] },
  linear: { icon: SiLinear, color: 'oklch(0.53 0.15 277)', words: ['working in Linear', 'worked in Linear'] },
  sentry: { icon: SiSentry, color: 'oklch(0.42 0.11 300)', words: ['checking Sentry', 'checked Sentry'] },
  slack: { icon: FaSlack, color: 'oklch(0.44 0.13 315)', words: ['using Slack', 'used Slack'] },
  telegram: { icon: SiTelegram, color: 'oklch(0.62 0.13 235)' },
  agentmail: { icon: Send, color: ink.talk },
  gog: { icon: SiGmail, color: ink.trouble },
  npm: { icon: SiNpm, color: ink.trouble },
  'npm-watch': { icon: SiNpm, color: ink.trouble },
  bird: { icon: SiX, color: 'oklch(0.4 0.02 260)' },
  uptime: { icon: Radar, color: ink.done },
  diagnostics: { icon: Microscope, color: ink.lab },
  // What Wolfpack itself does, and what wolves and the owner say.
  repair: { icon: Zap, color: ink.ask },
  watch: { icon: Eye, color: ink.watch },
  merged: { icon: GitMerge, color: ink.merge },
  quest: { icon: Compass, color: ink.lab },
  taught: { icon: GraduationCap, color: ink.memory },
  handoff: { icon: Users, color: ink.team },
  job: { icon: Bot, color: ink.talk },
  resumed: { icon: RotateCcw, color: ink.done },
  wolfpack: { icon: Bot, color: ink.data },
  chat: { icon: MessageCircle, color: ink.talk },
  you: { icon: MessageSquareQuote, color: ink.you },
  asks: { icon: CircleHelp, color: ink.ask },
  done: { icon: CheckCheck, color: ink.done },
  trouble: { icon: Siren, color: ink.trouble },
}
const plain: Brand = { icon: PlugZap, color: ink.data }

// Hosted apps are named after the connection, such as linear-4a85.
export const brandOf = (name: string): Brand =>
  brands[name] ?? brands[name.split('.')[0]] ?? brands[name.split(/[.-]/)[0]] ?? plain

const went: Record<string, string> = {
  failed: 'and it failed',
  denied: 'and was refused',
  conflict: 'and hit a conflict',
  setup_required: 'but it needs setup',
  limited: 'and hit a limit',
  cancelled: 'and was stopped',
  interrupted: 'and was cut off',
  unknown: 'with no answer back',
  partial: 'in part',
  stale: 'too late',
}
/** What happened, to follow the wolf’s name. */
export function deed(item: StreamItem) {
  if (item.kind !== 'tool') return item.text ?? ''
  const words = brandOf(item.tool!).words
  const active = moving(item)
  const said = words
    ? words[active ? 0 : 1]
    : taskFeedLabel({ kind: 'tool', tool: item.tool!, outcome: active ? 'running' : 'ok' } as Parameters<
        typeof taskFeedLabel
      >[0])
        .replace('…', '')
        .replace(/^./, (first) => first.toLowerCase())
  return active ? 'is ' + said : said + (wentWrong(item) ? ' ' + (went[item.outcome!] ?? 'and it ended early') : '')
}
