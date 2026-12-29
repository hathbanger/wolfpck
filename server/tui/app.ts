import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import {
  CombinedAutocompleteProvider,
  Container,
  Editor,
  Loader,
  Markdown,
  matchesKey,
  ProcessTerminal,
  Spacer,
  Text,
  TruncatedText,
  TuiMainScreen,
  type AutocompleteItem,
  type AutocompleteProvider,
  type Component,
  type Terminal,
} from '@earendil-works/pi-tui'
import type { PackHistoryPage, PackSnapshot } from '../../runtime/pack-snapshot.ts'
import { command, defaultBinding, packView } from '../agents-cli.ts'
import type { Connection } from './client.ts'
import {
  commands,
  conversations,
  find,
  lines,
  oneLine,
  parseInput,
  shortModel,
  waiting,
  work,
  type CommandName,
  type Conversation,
  type Line,
  type Waiting,
} from './model.ts'
import { Picker, type Choice } from './picker.ts'
import { blue, bold, dim, editorTheme, markdownTheme, red, safe, tint, yellow } from './theme.ts'

type View = PackSnapshot & { rev?: number }
type PackRow = { id: string; name: string; paused: number }
type Shown = { block: Container; body: Text | Markdown; text: string }

const historyLimit = 80
const refreshEvery = 400
const marks = { 'needs-you': '?', working: '●', waiting: '○', idle: ' ' }
const activityText = { 'needs-you': 'needs you', working: 'working', waiting: 'waiting', idle: '' }

export function openTerminal(
  connection: Connection,
  options: { pack?: string; terminal?: Terminal; cwd?: string; onExit: () => void },
) {
  const { call } = connection
  const cwd = options.cwd ?? process.cwd()
  const terminal = options.terminal ?? new ProcessTerminal()
  const tui = new TuiMainScreen(terminal)
  const chat = new Container(),
    live = new Container(),
    prompt = new Container(),
    foot = new Container()
  const editor = new Editor(tui, editorTheme, { paddingX: 1, autocompleteMaxVisible: 8 })
  const spinner = new Loader(tui, blue, dim, '')
  spinner.stop()
  const closing = new AbortController()
  const memory = connection.remembered()
  const shown = new Map<string, Shown>()

  let packs: PackRow[] = []
  let pack: PackRow | undefined
  let view: View | undefined
  let thread: string | undefined
  let lastLine: Line | undefined
  let answering: Waiting | undefined
  let unsent: { thread: string; text: string; key: string } | undefined
  let online = true
  let armed: { key: string; until: number } | undefined
  let hint = ''
  let hintTimer: ReturnType<typeof setTimeout> | undefined
  let refreshing: Promise<void> | undefined
  let again = false
  let scheduled: ReturnType<typeof setTimeout> | undefined
  let selection = 0

  const run = <T = any>(action: string, args: Record<string, unknown>, timeout?: number): Promise<T> =>
    command(call, action, args, timeout)
  const people = () => (view ? conversations(view) : [])
  const current = () => people().find((c) => c.thread === thread)
  const pending = () => (view ? waiting(view) : [])

  function say(text: string, paint: (text: string) => string = dim) {
    chat.addChild(new Spacer(1))
    chat.addChild(new Text(paint(safe(text)), 1, 0))
    lastLine = undefined
    tui.requestRender()
  }
  const fail = (error: unknown) => say(error instanceof Error ? error.message : String(error), red)

  function flash(text: string) {
    hint = text
    clearTimeout(hintTimer)
    hintTimer = setTimeout(() => {
      hint = ''
      status()
    }, 2500)
    status()
  }

  function show(line: Line) {
    const text = safe(line.text)
    const known = shown.get(line.id)
    if (known) {
      if (known.text !== text) {
        known.text = text
        known.body.setText(line.author === 'you' ? `${blue('›')} ${text}` : text)
      }
      return
    }
    const block = new Container()
    const follows =
      lastLine?.author === line.author && lastLine.name === line.name && line.at - lastLine.at < 10 * 60_000
    block.addChild(new Spacer(1))
    let body: Text | Markdown
    if (line.author === 'you') body = new Text(`${blue('›')} ${text}`, 1, 0)
    else {
      const paint = line.error
        ? red
        : line.author === 'agent'
          ? tint(view?.agents.find((a) => a.name === line.name)?.color ?? null)
          : dim
      if (!follows)
        block.addChild(
          new Text(
            `${paint('●')} ${bold(safe(line.name))}  ${dim(new Date(line.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}`,
            1,
            0,
          ),
        )
      body = new Markdown(
        text,
        3,
        0,
        markdownTheme,
        line.author === 'agent' ? undefined : { color: line.error ? red : dim },
      )
    }
    block.addChild(body)
    chat.addChild(block)
    shown.set(line.id, { block, body, text })
    lastLine = line
  }

  function status() {
    if (closing.signal.aborted) return
    live.clear()
    const now = current()
    const asks = pending()
    const here = asks.filter((w) => w.thread === thread)
    if (now?.activity === 'working') {
      spinner.setMessage(
        safe(
          oneLine(
            [`${now.name} is working`, now.doing].filter(Boolean).join(' · '),
            Math.max(20, terminal.columns - 6),
          ),
        ),
      )
      spinner.start()
      live.addChild(spinner)
    } else spinner.stop()
    for (const ask of here) {
      live.addChild(new Spacer(1))
      live.addChild(
        new Text(
          `${yellow('?')} ${bold(safe(ask.agent))} ${ask.kind === 'question' ? 'asks' : 'needs you'}: ${safe(oneLine(ask.text, 400))}\n${dim(ask.kind === 'app' ? 'Open the Wolfpack app to answer this one.' : '/inbox to answer')}`,
          1,
          0,
        ),
      )
    }
    live.addChild(new Spacer(1))
    const all = people()
    const busy = all.filter((c) => c.activity === 'working').length
    const left = [pack?.name, now?.name, now?.model]
      .filter((part): part is string => !!part)
      .map(safe)
      .join(' · ')
    const right = [
      !online && red('reconnecting…'),
      pack?.paused && yellow('paused'),
      busy && `${busy} working`,
      asks.length && yellow(`${asks.length} need${asks.length === 1 ? 's' : ''} you`),
    ]
      .filter(Boolean)
      .join(dim(' · '))
    foot.clear()
    foot.addChild(
      new TruncatedText(
        hint
          ? yellow(hint)
          : answering
            ? yellow(`Answering ${safe(answering.agent)} · enter to send · esc to cancel`)
            : [dim(left || '/help for commands'), right].filter(Boolean).join(dim('  ·  ')),
        1,
        0,
      ),
    )
    editor.borderColor = answering ? yellow : dim
    tui.requestRender()
  }

  function useEditor() {
    prompt.clear()
    prompt.addChild(editor)
    tui.setFocus(editor)
    tui.requestRender()
  }

  function pick(title: string, detail: string, choices: Choice[]) {
    const picker = new Picker(title, detail, choices, (choice) => {
      useEditor()
      if (choice) attempt(() => choice.run())
    })
    prompt.clear()
    prompt.addChild(picker as Component)
    tui.setFocus(picker)
    tui.requestRender()
  }

  const attempt = async (work: () => unknown) => {
    try {
      await work()
    } catch (error) {
      fail(error)
    }
  }

  async function load() {
    const target = pack,
      mark = selection
    if (!target) return
    const next = await run<View>('snapshot', { pack: target.id, history: 'list', ...(view && { rev: view.rev }) })
    if (mark !== selection) return
    if (next.agents) view = next
    if (view) pack = { ...target, name: view.pack.name, paused: view.pack.paused ?? 0 }
    if (thread && view && !people().some((c) => c.thread === thread)) {
      thread = undefined
      say('That chat is no longer in this Pack.')
    }
    if (thread) {
      const page = await run<PackHistoryPage>('history', { pack: target.id, thread, limit: historyLimit })
      if (mark !== selection || !view) return
      for (const line of lines(page, view.agents)) show(line)
    }
    if (answering && !pending().some((w) => w.id === answering!.id)) {
      answering = undefined
      flash('That question was already answered')
    }
    status()
  }

  function refresh(): Promise<void> {
    if (refreshing) {
      again = true
      return refreshing
    }
    refreshing = (async () => {
      do {
        again = false
        await load()
      } while (again && !closing.signal.aborted)
    })()
      .catch((error) => {
        if (online) fail(error)
      })
      .finally(() => {
        refreshing = undefined
      })
    return refreshing
  }

  function soon() {
    scheduled ??= setTimeout(() => {
      scheduled = undefined
      void refresh()
    }, refreshEvery)
  }

  function reset() {
    selection++
    answering = undefined
    shown.clear()
    lastLine = undefined
    chat.clear()
  }

  async function openChat(conversation: Pick<Conversation, 'thread' | 'name' | 'detail'>) {
    if (conversation.thread === thread) return
    reset()
    thread = conversation.thread
    if (pack) memory.threads[pack.id] = thread
    connection.remember(memory)
    chat.addChild(new Text(`${bold(safe(conversation.name))}  ${dim(safe(conversation.detail))}`, 1, 0))
    tui.requestRender(true)
    await refresh()
    if (!shown.size) say(`Say hello, or give ${conversation.name} something to do.`)
  }

  async function openPack(next: PackRow) {
    reset()
    pack = next
    view = undefined
    thread = undefined
    memory.pack = next.id
    connection.remember(memory)
    tui.requestRender(true)
    await refresh()
    const all = people()
    const team = all.filter((c) => c.member !== view?.resident?.member)
    const first = all.find((c) => c.thread === memory.threads[next.id]) ?? team[0] ?? all[0]
    if (first) await openChat(first)
    if (!team.length) say('Add your first agent: /new-agent <name> <role>')
    status()
  }

  const choosePack = () =>
    pick(
      'Choose a Pack',
      '',
      packs.map((p) => ({ value: p.id, label: p.name, description: p.paused ? 'paused' : '', run: () => openPack(p) })),
    )
  const chooseAgent = () =>
    pick(
      pack?.name ?? 'Team',
      '',
      people().map((c) => ({
        value: c.thread,
        label: `${marks[c.activity]} ${c.name}`,
        description: [activityText[c.activity], c.activity === 'idle' ? c.detail : c.doing || c.detail]
          .filter(Boolean)
          .join(' · '),
        run: () => openChat(c),
      })),
    )

  function chooseAnswer(ask: Waiting) {
    const where = people().find((c) => c.thread === ask.thread)
    const go =
      where && where.thread !== thread
        ? [{ value: 'chat', label: `Open ${where.name}’s chat`, run: () => openChat(where) }]
        : []
    if (ask.kind === 'question') {
      const answer = (text: string) => submitAnswer(ask, text)
      return pick(`${ask.agent} asks`, [ask.text, ask.detail].filter(Boolean).join('\n\n'), [
        ...ask.answers.map((text) => ({ value: text, label: text, run: () => answer(text) })),
        {
          value: 'write',
          label: 'Write an answer',
          run: () => {
            answering = ask
            status()
          },
        },
        ...go,
      ])
    }
    if (ask.kind === 'app')
      return pick(`${ask.agent} needs you`, `${ask.text}\n\nOpen the Wolfpack app to answer this one.`, [
        ...go,
        { value: 'close', label: 'Close', run: () => {} },
      ])
    const decide = async (args: Record<string, unknown>, done: string) => {
      await run('approve', { pack: pack!.id, id: ask.id, ...args }, 180_000)
      say(done)
      await refresh()
    }
    pick(
      `${ask.agent}: ${ask.text}`,
      ask.detail,
      ask.assignment
        ? [
            { value: 'once', label: 'Allow once', run: () => decide({ decision: 'once' }, 'Allowed once.') },
            {
              value: 'always',
              label: 'Always allow this handoff',
              run: () => decide({ decision: 'always' }, 'Allowed, now and next time.'),
            },
            { value: 'deny', label: 'Deny', run: () => decide({ decision: 'deny' }, 'Denied.') },
          ]
        : [
            { value: 'allow', label: 'Allow', run: () => decide({ allow: true }, 'Allowed.') },
            { value: 'deny', label: 'Deny', run: () => decide({ allow: false }, 'Denied.') },
          ],
    )
  }

  async function submitAnswer(ask: Waiting, text: string, typed = false) {
    await run('answerInput', {
      pack: pack!.id,
      id: ask.id,
      version: ask.version,
      answer: text,
      typed,
      connectedOwner: true,
    })
    if (answering?.id === ask.id) answering = undefined
    if (ask.thread !== thread) say(`Answered ${ask.agent}.`)
    await refresh()
  }

  async function stop(id: string, chatThread: string, title: string) {
    await run('conversationCancel', { pack: pack!.id, thread: chatThread, id })
    say(`Stopped: ${title}`)
    await refresh()
  }
  const mine = () => (view ? work(view).filter((w) => w.thread === thread) : [])
  function choose(title: string, act: (w: ReturnType<typeof work>[number]) => unknown) {
    const items = mine()
    if (!items.length) return say(`Nothing is running in ${current()?.name ?? 'this chat'}.`)
    if (items.length === 1) return act(items[0])
    pick(
      title,
      '',
      items.map((w) => ({ value: w.id, label: w.title, description: w.state, run: () => act(w) })),
    )
  }

  const usage = (name: CommandName) => {
    const found = commands.find((c) => c.name === name)
    return `Usage: /${name} ${found && 'argumentHint' in found ? found.argumentHint : ''}`.trim()
  }

  const actions: Record<CommandName, (rest: string) => unknown> = {
    agent(rest) {
      if (!pack) return choosePack()
      if (!rest) return chooseAgent()
      const match = find(people(), rest)
      if (!match) return say(`No single agent or group matches “${rest}”.`)
      return openChat(match)
    },
    async pack(rest) {
      packs = await run<PackRow[]>('packs', {})
      if (!rest) return choosePack()
      const match = find(packs, rest)
      return match ? openPack(match) : say(`No single Pack matches “${rest}”.`)
    },
    inbox() {
      const asks = pending()
      if (!asks.length) return say('Nothing needs you.')
      const first = asks.filter((w) => w.thread === thread)
      if (asks.length === 1) return chooseAnswer(asks[0])
      pick(
        'Waiting for you',
        '',
        [...first, ...asks.filter((w) => w.thread !== thread)].map((w) => ({
          value: w.id,
          label: w.agent,
          description: oneLine(w.text),
          run: () => chooseAnswer(w),
        })),
      )
    },
    tasks() {
      const all = view ? work(view) : []
      if (!all.length) return say('Nothing is running.')
      pick(
        'Running work',
        '',
        all.map((w) => ({
          value: w.id,
          label: `${w.agent}: ${w.title}`,
          description: [w.state, w.doing].filter(Boolean).join(' · '),
          run: () =>
            pick(w.title, `${w.agent} · ${w.state}`, [
              {
                value: 'open',
                label: 'Open the chat',
                run: () => {
                  const c = people().find((x) => x.thread === w.thread)
                  return c && openChat(c)
                },
              },
              { value: 'stop', label: 'Stop this work', run: () => stop(w.id, w.thread, w.title) },
            ]),
        })),
      )
    },
    steer(rest) {
      if (!rest) return say(usage('steer'))
      return choose('Steer which work?', async (w) => {
        await run('conversationSteer', { pack: pack!.id, thread: w.thread, id: w.id, text: rest })
        await refresh()
      })
    },
    stop: () => choose('Stop which work?', (w) => stop(w.id, w.thread, w.title)),
    async 'new-agent'(rest) {
      const [, name, role] = /^(\S+)\s+([\s\S]+)$/.exec(rest) ?? []
      if (!pack || !name) return say(usage('new-agent'))
      let roster = view?.agents ?? []
      for (const other of packs) if (!roster.length) roster = ((await packView(call, other.id)) as PackSnapshot).agents
      if (!roster.length)
        return say(
          'Choose a model for your first agent: wolfpack agent create --pack <name> --name <name> --role <role> --provider <provider> --model <model>',
        )
      const binding = defaultBinding(roster.map((a) => ({ ...a, avatar: a.avatar ?? '' })))
      const created = await run<string>('agent', {
        pack: pack.id,
        request: randomUUID(),
        name,
        role,
        avatar: [...name][0].toUpperCase(),
        binding,
      })
      await openChat({ thread: created, name, detail: role })
      say(
        `${name} runs on ${shortModel(binding.model)}${binding.effort ? ` ${binding.effort}` : ''}. Change it in the app.`,
      )
    },
    async 'new-pack'(rest) {
      const [, name, folder] = /^(.+?)(?:\s+([~/.]\S*))?$/.exec(rest) ?? []
      if (!name) return say(usage('new-pack'))
      const homebase = folder ? resolve(cwd, folder.replace(/^~(?=\/|$)/, homedir())) : ''
      const id = await run<string>(
        'createPack',
        { request: randomUUID(), name, workspace: { homebase, instructionMode: 'none' } },
        180_000,
      )
      packs = await run<PackRow[]>('packs', {})
      const created = packs.find((p) => p.id === id)
      if (created) await openPack(created)
    },
    async pause() {
      if (!pack) return
      await run('pause', { pack: pack.id, paused: true })
      say(`${pack.name} is paused. /resume to start it again.`)
      await refresh()
    },
    async resume() {
      if (!pack) return
      await run('pause', { pack: pack.id, paused: false })
      say(`${pack.name} is running.`)
      await refresh()
    },
    help() {
      const rows = commands.map(
        (c) => `/${[c.name, 'argumentHint' in c ? c.argumentHint : ''].filter(Boolean).join(' ')}`,
      )
      const width = Math.max(...rows.map((r) => r.length)) + 2
      say(
        [
          ...commands.map((c, i) => rows[i].padEnd(width) + c.description),
          '',
          '@name'.padEnd(width) + 'Switch to that agent',
          'ctrl+t'.padEnd(width) + 'See the team',
          'shift+enter'.padEnd(width) + 'New line',
          'esc esc'.padEnd(width) + 'Stop the work in this chat',
          'ctrl+c ctrl+c'.padEnd(width) + 'Leave',
        ].join('\n'),
        (text) => text,
      )
    },
    quit: () => close(),
  }

  async function submit(raw: string) {
    const text = raw.trim()
    if (!text) return
    editor.addToHistory(text)
    if (answering) {
      const ask = answering
      try {
        await submitAnswer(ask, text, true)
      } catch (error) {
        editor.setText(text)
        fail(error)
      }
      return
    }
    const input = parseInput(text, people())
    if (input.type === 'unknown') {
      editor.setText(text)
      return say(`There’s no /${input.name} command. /help lists them.`)
    }
    if (input.type === 'command') return attempt(() => actions[input.name](input.rest))
    if (input.type === 'switch') return attempt(() => actions.agent(input.to))
    if (!pack || !thread) {
      editor.setText(text)
      return say(pack ? 'Add an agent first: /new-agent <name> <role>' : 'Choose a Pack first: /pack')
    }
    const target = { pack: pack.id, thread }
    const key = unsent?.thread === thread && unsent.text === text ? unsent.key : randomUUID()
    try {
      await run('message', { ...target, key, text, connectedOwner: true })
      unsent = undefined
      await refresh()
    } catch (error) {
      unsent = { thread: target.thread, text, key }
      if (!editor.getText()) editor.setText(text)
      say(`Not sent: ${error instanceof Error ? error.message : error} Press enter to try again.`, red)
    }
  }

  const twice = (key: string, prompt: string) => {
    if (armed?.key === key && armed.until > Date.now()) {
      armed = undefined
      return true
    }
    armed = { key, until: Date.now() + 2500 }
    flash(prompt)
    return false
  }

  let closed = false
  function close() {
    if (closed) return
    closed = true
    closing.abort()
    clearTimeout(scheduled)
    clearTimeout(hintTimer)
    spinner.stop()
    void terminal
      .drainInput()
      .catch(() => {})
      .then(() => {
        tui.stop()
        options.onExit()
      })
  }

  const slash = new CombinedAutocompleteProvider(
    commands.map((c) => ({
      ...c,
      getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
        const names = c.name === 'agent' ? people() : c.name === 'pack' ? packs : []
        return names
          .filter((n) => n.name.toLowerCase().startsWith(prefix.toLowerCase()))
          .map((n) => ({ value: n.name, label: safe(n.name) }))
      },
    })),
    cwd,
  )
  const completions: AutocompleteProvider = {
    triggerCharacters: ['@'],
    async getSuggestions(text, row, column, request) {
      const before = text[row].slice(0, column)
      const at = /(?:^|\s)(@\S*)$/.exec(before)?.[1]
      if (at) {
        const items = people()
          .filter((c) => c.name.toLowerCase().startsWith(at.slice(1).toLowerCase()))
          .map((c) => ({ value: '@' + c.name, label: safe(c.name), description: safe(c.detail) }))
        return items.length ? { items, prefix: at } : null
      }
      return row === 0 && before.startsWith('/')
        ? slash.getSuggestions(text, row, column, { ...request, force: false })
        : null
    },
    applyCompletion: (...args) => slash.applyCompletion(...args),
  }

  editor.setAutocompleteProvider(completions)
  editor.onSubmit = (text) => void submit(text)
  tui.addInputListener((data) => {
    const picking = prompt.children[0] !== editor
    if (matchesKey(data, 'ctrl+c')) {
      if (picking) useEditor()
      else if (editor.getText()) editor.setText('')
      else if (twice('leave', 'Press ctrl+c again to leave. Agents keep working.')) close()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+d') && !picking && !editor.getText()) {
      close()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+t') && !picking) {
      void attempt(() => actions.agent(''))
      return { consume: true }
    }
    if (matchesKey(data, 'escape') && !picking && !editor.isShowingAutocomplete()) {
      if (answering) {
        answering = undefined
        status()
      } else if (mine().length && twice('stop', `Press esc again to stop ${current()?.name ?? 'this work'}`))
        void attempt(() => actions.stop(''))
      return { consume: true }
    }
  })

  for (const part of [
    new Text(`${bold('wolfpack')}  ${dim('/help for commands · ctrl+t for the team')}`, 1, 0),
    new Spacer(1),
    chat,
    live,
    prompt,
    foot,
  ])
    tui.addChild(part)
  useEditor()
  status()
  tui.start()
  terminal.setTitle('wolfpack')
  void connection.watch(
    closing.signal,
    (event) => {
      if (event.type === 'hello' && view) view.rev = undefined
      if (
        event.type === 'hello' ||
        (event.pack && event.pack === pack?.id && (event.type === 'changed' || event.type === 'data'))
      )
        soon()
    },
    (state) => {
      if (online === state) return
      online = state
      status()
    },
  )
  const ready = attempt(async () => {
    packs = await run<PackRow[]>('packs', {})
    if (options.pack) {
      const wanted = packs.find((p) => p.id === options.pack) ?? find(packs, options.pack)
      if (wanted) return openPack(wanted)
      say(`No single Pack matches “${options.pack}”.`)
      return choosePack()
    }
    const last = packs.find((p) => p.id === memory.pack) ?? (packs.length === 1 ? packs[0] : undefined)
    if (last) return openPack(last)
    if (packs.length) return choosePack()
    say('Create your first Pack: /new-pack <name> [project folder]')
  })
  return { ready, close, tui }
}
