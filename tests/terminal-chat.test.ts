import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { openTerminalChat, terminalChat, terminalScope } from '../runtime/terminal-chat.ts'

test('a terminal is bound to one chat and answers only questions routed to it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-terminal-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Rex proof')
  const binding = { provider: 'ollama', model: 'fixture' } as const
  try {
    const thread = p.agent('Dispatch', 'Lead', 'D', binding)
    const specialist = p.agent('Scout', 'Verifier', 'S', binding)
    const ticket = openTerminalChat(dir, p.id, thread)
    assert.deepEqual(terminalScope(dir, ticket.token), { pack: p.id, thread })
    assert.equal(terminalScope(dir, randomUUID()), undefined)
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)',root,'Verify a question')
    const owner = (id: string) => p.one('select owner from threads where id=?',id).owner
    const lead = p.task(root,owner(thread),thread,'Ask Scout','waiting_for_teammate')
    const child = p.task(root,owner(specialist),specialist,'Check the build','waiting_for_input',lead)
    const card = p.askOwner(p.one('select * from tasks where id=?',child),'Which build?')
    p.event(thread,lead,'owner','text',{text:'Original request'})
    p.event(specialist,child,owner(specialist),'text',{text:'Private conversation'})
    const hidden = p.event(thread,lead,owner(thread),'text',{text:'Hidden'})
    p.run('insert into hidden_messages values(?)', hidden)
    const command = async (name: string, args: Record<string, any>) => {
      assert.equal(args.pack,p.id)
      if (name === 'answerInput') {
        p.tx(() => p.answerAssignmentQuestion(p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', args.id),args.answer))
      } else {
        assert.equal(name,'message')
        assert.equal(args.thread,thread)
        p.message(thread,args.text)
      }
    }
    const read = await terminalChat(p,thread,{action:'read'},command)
    assert.deepEqual(read.messages.map((m: {text: string}) => m.text), ['Original request'])
    assert.equal(read.questions[0].id, card)
    const answer = {action:'answer',id:card,version:1,text:'Build 12'}
    await assert.rejects(terminalChat(p,specialist,answer,command), /no longer pending/)
    await terminalChat(p,thread,answer,command)
    assert.equal(p.one('select state from tasks where id=?', child).state,'queued')
    await assert.rejects(terminalChat(p,thread,answer,command),/no longer pending/)
    const send = {action:'send',key:randomUUID(),text:'Hello from Rex'}
    await assert.rejects(terminalChat(p,thread,{...send,thread:specialist},command))
    await terminalChat(p,thread,send,command)
    const updated = await terminalChat(p,thread,{action:'read',after:read.messages[0].seq},command)
    assert.deepEqual(updated.messages.map((m: {text: string}) => m.text), ['Hello from Rex'])
    assert.equal(updated.questions.length,0)
    ticket.close()
    assert.equal(terminalScope(dir,ticket.token),undefined)
  } finally { p.db.close(); rmSync(dir,{recursive:true,force:true}) }
})
