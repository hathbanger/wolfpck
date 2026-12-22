import { councilReadSourceTool } from './knowledge.ts'
import type { ToolHandler } from './index.ts'
import { conveneCouncil } from '../../council-convene.ts'
import {
  askMember,
  fileAssessment,
  fileReport,
  postTake,
  readArtifact,
  setTemperature,
  takePosition,
} from '../../council.ts'
import { ruleAnswer } from '../../council-hearing.ts'
import { KitError } from '../contracts.ts'
import { readCouncilRecords } from '../../council-records.ts'
import { type InvokeState } from '../host.ts'

async function councilConveneTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result } = inv
  c.guard()
  const data = await conveneCouncil(p, c, a as { council: string; proposal: string; title?: string })
  result.data = data
  result.summary =
    'The ' +
    data.council +
    (data.phase === 'assessing' ? ' council is assessing.' : ' council status: ' + data.phase + '.') +
    (data.watch ? ' Watch: ' + data.watch : '')
  result.provenance = ['council/' + data.session]
  return 'settled'
}

async function councilRecordsTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result } = inv
  c.guard()
  const data = readCouncilRecords(p, c, a)
  result.data = data
  result.summary = data.hearing ? 'Hearing docket in ' + data.pack : 'Council records in ' + data.pack
  return 'settled'
}

async function councilReadArtifactTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result } = inv
  c.guard()
  const data = readArtifact(p, c.session, a.artifact, a.from, a.lines)
  result.data = data
  result.summary = data.name + ' lines ' + data.from + '–' + data.to + ' of ' + data.total
  result.provenance = ['council/' + data.artifact + '#L' + data.from + '-' + data.to]
  return 'settled'
}

async function councilFilingTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result, tool: t } = inv
  try {
    result.data = p.tx(() => {
      c.guard()
      const task = p.one(
        "select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'",
        c.run,
      )
      const filed = t === 'council.assess' ? fileAssessment(p, task.id, a) : fileReport(p, task.id, a)
      p.finish(task, 'completed')
      return filed
    })
  } catch (e) {
    if (e instanceof KitError) throw e
    throw new KitError('failed', e instanceof Error ? e.message : 'The Council could not file this.')
  }
  result.summary =
    t === 'council.assess'
      ? 'Assessment filed. The Council sees it once every member has filed.'
      : 'Report filed for the humans to review.'
  return 'settled'
}

async function councilTurnTool(inv: InvokeState): Promise<'settled' | void> {
  const { p, c, a, result, tool: t } = inv
  try {
    const data = p.tx(() => {
      c.guard()
      const task = p.one(
        "select t.* from tasks t join segments s on s.task=t.id where s.id=? and t.state='running'",
        c.run,
      )
      return t === 'council.rule'
        ? ruleAnswer(p, task, a)
        : t === 'council.post'
          ? postTake(p, task, a)
          : t === 'council.ask'
            ? askMember(p, task, a)
            : t === 'council.temperature'
              ? setTemperature(p, task, a)
              : takePosition(p, task, a)
    })
    result.data = data
    result.summary =
      'ruling' in data
        ? 'Ruling recorded on item ' + data.item + '.'
        : 'posted' in data
          ? 'Closing post published.'
          : 'value' in data
            ? 'Gauge set to ' + data.value + '.'
            : 'to' in data
              ? 'Question put to ' + data.to + '. Their answer will appear in the chat.'
              : 'Position recorded on ' + data.target + '’s finding ' + data.finding + '.'
  } catch (e) {
    if (e instanceof KitError) throw e
    throw new KitError('failed', e instanceof Error ? e.message : 'The Council could not record this.')
  }
  return 'settled'
}

export const councilHandlers = {
  'council.convene': councilConveneTool,
  'council.records': councilRecordsTool,
  'council.read_source': councilReadSourceTool,
  'council.read_artifact': councilReadArtifactTool,
  'council.assess': councilFilingTool,
  'council.ask': councilTurnTool,
  'council.position': councilTurnTool,
  'council.temperature': councilTurnTool,
  'council.post': councilTurnTool,
  'council.rule': councilTurnTool,
  'council.report': councilFilingTool,
} satisfies Record<string, ToolHandler>
