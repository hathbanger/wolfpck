import type { ToolId } from './contracts.ts'
import { extensionTool } from '../extensions/registry.ts'

type SearchableTool = { id: string; d: { category: string; provider: string; description: string } }

const commonWords = new Set([
  'about', 'and', 'can', 'could', 'do', 'does', 'every', 'exist', 'find', 'for', 'from', 'get', 'give',
  'has', 'have', 'how', 'in', 'into', 'is', 'it', 'its', 'me', 'my', 'of', 'on', 'or', 'please', 'see',
  'show', 'some', 'that', 'the', 'their', 'this', 'to', 'up', 'use', 'was', 'were', 'what', 'when',
  'where', 'whether', 'which', 'will', 'with', 'would', 'you',
])

const phrases: Partial<Record<ToolId, string[]>> = {
  'assignment.brief': ['assigned', 'assignment instructions', 'assigned work'],
  'team.access': ['open permissions', 'enable tools', 'turn on access', 'full permissions', 'tool is disabled', 'permission denied'],
  'team.den': ['create den', 'ideate a crew', 'spin up another den', 'add wolves', 'propose a wolf'],
  'team.consult': ['coordinate a consultation', 'consult a teammate', 'delegate to a teammate', 'ask a specialist'],
  'connections.send': ['send telegram message', 'message a contact', 'send slack dm', 'send through connected agent'],
  'computer.chrome': ['visible browser tab', 'browser screenshot', 'capture chrome', 'open tab', 'current tab', 'active tab', 'on this page', 'read this page', 'current page', 'web page'],
  'computer.window': ['mac window', 'app window', 'open window', 'frontmost app', 'frontmost window', 'focused app', 'native window', 'native computer use', 'desktop app window', 'calculator', 'textedit'],
  'computer.run': ['offline terminal', 'execute command', 'run local program'],
  'computer.tools': ['command installed', 'available commands', 'installed programs'],
  'github.issue_update': ['pull request diff', 'post review', 'post comment'],
  'github.issues': ['review comments', 'issue comments', 'review threads'],
  'github.watch': ['wait ci', 'watch ci', 'ci status changes', 'pr status changes', 'pr checks change'],
  'knowledge.librarian': ['ask librarian', 'consult librarian', 'pack librarian', 'documentation cleanup'],
  'knowledge.search': ['pack knowledge', 'search knowledge', 'find facts'],
  'memory.write': ['save team decision', 'remember for later', 'record decision', 'retain decision', 'write memory'],
  'pack.query': ['how many tasks', 'count tasks', 'sql query', 'aggregate data'],
  'pack.schema': ['database tables', 'table columns', 'describe table'],
  'people.lookup': ['find a person', 'human contact', 'people directory', 'address book', 'contact alias', 'github handle'],
  'people.suggest': ['remember contact', 'save contact', 'record contact', 'add person'],
  'people.remember': ['dossier', 'birthday', 'remember about a person', 'teammate role', 'person facts'],
  'people.invite': ['invite teammate', 'invite link', 'profile link', 'onboard person', 'dossier invite'],
  'owner.notify': ['notify the owner', 'tell andrew', 'ping the owner', 'im done', 'im stuck', 'push notification'],
  'slack.alert_watch': ['alerts-staging', 'sentry alert reactions', 'stop the emoji reactions', 'stop commenting on alerts', 'mute the alert watch', 'eyes reaction'],
  'slack.dm': ['slack dm', 'direct message', 'message on slack', 'send on slack', 'dm someone'],
  'slack.status': ['slack scopes', 'slack permissions'],
  'slack.channels': ['find channel', 'list slack channels'],
  'slack.read': ['read slack thread', 'slack permalink'],
  'slack.edit': ['edit slack message', 'change slack post', 'update slack message'],
  'slack.delete': ['remove slack post', 'delete slack message'],
  'slack.reply': ['slack thread reply', 'reply on slack'],
  'slack.react': ['slack emoji', 'add reaction', 'remove reaction'],
  'slack.upload': ['share file on slack', 'upload slack attachment'],
  'slack.post': ['post to slack', 'send to channel', 'slack channel message', 'share in slack', 'post in channel'],
  'pages.unpublish': ['remove page', 'delete page', 'revoke page', 'take down report'],
  'pages.access': ['cannot open page', 'page access', 'locked out of a page', 'let someone in', 'approve access request', 'share page with'],
  'pages.list': ['old reports', 'published reports', 'recent reports'],
  'profile.edit': ['change my behavior', 'change how i talk', 'update my role', 'my personality', 'my tone', 'be shorter from now on', 'edit my profile'],
  'project.context': ['checkouts', 'working directory', 'project remotes'],
  'routine.chat': ['schedule every morning', 'schedule run', 'run every morning', 'schedule recurring', 'recurring reminder'],
  'source.read': ['source file', 'file contents', 'file lines', 'open lines', 'read source', 'read file'],
}

function words(text: string) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter(word => word.length > 1 && !commonWords.has(word))
    .map(word => word.length > 4 && word.endsWith('s') && !/(ss|us)$/.test(word) ? word.slice(0, -1) : word)
}

const phraseIndex = new Map(Object.entries(phrases).map(([id, entries]) => [id, entries!.map(phrase => ' ' + words(phrase).join(' ') + ' ')]))
const extensionPhrases = (id: string) => extensionTool(id)?.spec.search?.map(phrase => ' ' + words(phrase).join(' ') + ' ')

export function searchTools<T extends SearchableTool>(query: string, tools: readonly T[], limit: number): T[] {
  const tokens = words(query)
  const phrase = ' ' + tokens.join(' ') + ' '
  const terms = new Set(tokens)
  return tools.map(tool => {
    const id = new Set(words(tool.id))
    const category = new Set(words(tool.d.category + ' ' + tool.d.provider))
    const description = new Set(words(tool.d.description))
    const descriptorScore = [...terms].reduce((score, term) =>
      score + (id.has(term) ? 4 : 0) + (category.has(term) ? 2 : 0) + (description.has(term) ? 1 : 0), 0)
    const intentMatch = (phraseIndex.get(tool.id) ?? extensionPhrases(tool.id))?.some(entry => phrase.includes(entry))
    const intentScore = intentMatch ? 16 : 0
    return { tool, score: descriptorScore + intentScore }
  }).filter(match => match.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(match => match.tool)
}
