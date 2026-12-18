const action =
  /^(?:open|check|verify|run|build|install|start|stop|set|choose|create|add|remove|copy|test|send|confirm|inspect|review|record|restart|restore|deploy|select|click|wait|save|read|compare|update|publish|connect|enable|disable|repeat|apply|download|execute|validate|ensure|use|write|list|count|print|capture|report)\b/i
const procedural =
  /runbooks?|procedure|checklist|quick\s?start|how[- ]to|walkthrough/i
const label = (s: string) =>
  s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*]+/g, '')
    .trim()

// Prefer the author's checklist. Prose and headings provide a fallback for runbooks without numbered steps.
export function runbookSteps(raw: string, path: string) {
  const steps: string[] = [],
    prose: string[] = [],
    headings: string[] = []
  let group: string[] = [],
    listIsProcedure = false
  let fence = '',
    title = '',
    section = ''
  function finishGroup() {
    if (listIsProcedure) steps.push(...group)
    group = []
    listIsProcedure = false
  }
  for (const line of raw.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && !fence) {
      fence = marker
      continue
    }
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
      continue
    }
    if (!line.trim()) continue
    const heading = /^(#{1,6})\s+(.+)/.exec(line)
    if (heading) {
      finishGroup()
      section = label(heading[2])
      if (heading[1] === '#') title = section
      const namedStep = /^Step\s+\d+[.:)\s–—-]+(.+)/i.exec(section)?.[1]
      if (namedStep) steps.push(namedStep)
      else if (
        heading[1] !== '#' &&
        procedural.test(path + ' ' + title) &&
        action.test(section)
      )
        headings.push(section)
      continue
    }
    const item = /^\s*(\d+[.)]|[-*+]\s+\[[ xX]\])\s+(.+)/.exec(line)
    if (item) {
      const text = label(item[2])
      group.push(text)
      listIsProcedure ||=
        action.test(text) || item[1].includes('[') || procedural.test(section)
      continue
    }
    if (!/^\s/.test(line)) finishGroup()
    const text = label(line.replace(/^\s*[-*+]\s+/, ''))
    if (
      procedural.test(path + ' ' + title + ' ' + section) &&
      action.test(text)
    )
      prose.push(text)
  }
  finishGroup()
  return steps.length ? steps : prose.length ? prose : headings
}
