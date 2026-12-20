import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Pack } from '../store.ts'
import { KitError, deny, type Principal, type Row } from './contracts.ts'
import { confinedBytes, safeJson } from './sources.ts'

type DesktopFlow = { buttons: string[]; heading: string }
const asset = /^[a-zA-Z0-9_-]+\.(?:js|css|woff2)$/

// Use the checked-out renderer build as data. No checkout main process, preload or build scripts are executed.
export async function readDesktopBuild(root: string) {
  try {
    const manifest = await safeJson(root, join(root, 'package.json'), 256000)
    if (manifest.name !== 'wolfpack-desktop')
      throw new KitError(
        'setup_required',
        'Select a Wolfpack desktop checkout as the Pack homebase.',
      )
    const dist = join(root, 'dist'),
      assets = join(dist, 'assets')
    const index = (
      await confinedBytes(root, join(dist, 'index.html'), 32768)
    ).bytes.toString('utf8')
    const js = index.match(
      /<script\b[^>]*\bsrc="\.\/assets\/((?:index|main)-[\w-]+\.js)"/,
    )?.[1]
    const css = index.match(
      /<link\b[^>]*\bhref="\.\/assets\/((?:index|main)-[\w-]+\.css)"/,
    )?.[1]
    if (!js || !css)
      throw new KitError(
        'setup_required',
        'Build the Wolfpack renderer in the Pack homebase and retry.',
      )
    if ((await fs.realpath(assets)) !== assets) deny()
    const names = (await fs.readdir(assets))
      .filter((name) => asset.test(name))
      .sort()
    if (names.length > 128)
      throw new KitError(
        'limited',
        'The desktop build contains too many assets.',
      )
    const paths = [
      ...names.map((name) => 'assets/' + name),
      'game-icons/-gi-circle-forest.svg',
    ]
    const files: Record<string, string> = {}
    const hash = createHash('sha256').update(index)
    let total = 0
    for (const path of paths) {
      const { bytes } = await confinedBytes(root, join(dist, path), 4_000_000)
      total += bytes.length
      if (total > 12_000_000)
        throw new KitError('limited', 'The desktop build exceeds 12 MB.')
      files[path] = bytes.toString('base64')
      hash
        .update(path)
        .update('\0')
        .update(createHash('sha256').update(bytes).digest())
    }
    if (!files['assets/' + js] || !files['assets/' + css])
      throw new Error('Incomplete build')
    return { js, css, files, digest: hash.digest('hex') }
  } catch (e) {
    if (e instanceof KitError) throw e
    throw new KitError(
      'setup_required',
      'Run the Wolfpack renderer build in this homebase before capturing the desktop.',
    )
  }
}

export function retainedDesktopProof(
  p: Pack,
  c: Principal,
  id: string,
  source: string,
) {
  const rows = p.rows(
    `select e.kind,e.bytes,e.id from kit_evidence e join kit_activity a on a.id=e.invocation
    where a.id=? and a.member=? and a.session=? and a.tool='desktop.verify' and a.outcome in ('ok','failed')
    and e.expires>? and not (context_expired(a.id) or context_expired(a.run) or context_expired(e.id))`,
    id,
    c.member,
    c.session,
    Date.now(),
  )
  const json = rows.find((row) => row.kind === 'application/json')
  if (!json)
    throw new KitError(
      'stale',
      'Choose a retained desktop capture from this agent and conversation.',
    )
  const report = JSON.parse(Buffer.from(json.bytes).toString())
  if (
    report.source !== source ||
    !['sidebar-chat-v1', 'button-flow-v1', 'sent-attachments-v1', 'project-library-v1', 'task-activity-v1'].includes(report.journey)
  )
    deny()
  const image = (key: string): Buffer => {
    const row = rows.find((row) => row.id === key && row.kind === 'image/png')
    if (!row)
      throw new KitError(
        'stale',
        'The desktop screenshot expired. Capture it again.',
      )
    return Buffer.from(row.bytes)
  }
  return { report, image }
}

type Capture = (op: string, args: Row, signal?: AbortSignal) => Promise<any>
export async function verifyDesktop(
  p: Pack,
  c: Principal,
  root: string,
  source: string,
  id: string,
  baseline: string | undefined,
  requestedFlow: DesktopFlow | undefined,
  requestedScene: 'sent-attachments' | 'project-library' | 'task-activity' | undefined,
  capture: Capture,
  signal: AbortSignal,
  guard: () => void,
  directory = '.',
  showPreview = false,
) {
  const previous = baseline
    ? retainedDesktopProof(p, c, baseline, source)
    : undefined
  if (previous && (previous.report.directory ?? '.') !== directory)
    throw new KitError('conflict', 'Use the same checkout directory for both captures.')
  const flow: DesktopFlow | undefined = requestedFlow ?? previous?.report.flow
  if (previous && JSON.stringify(previous.report.flow) !== JSON.stringify(flow))
    throw new KitError(
      'conflict',
      'Use the same button sequence and expected heading for both captures.',
    )
  const scene = requestedScene ?? previous?.report.scene
  if (scene && flow || previous && previous.report.scene !== scene)
    throw new KitError('conflict', 'Use the same desktop scene for both captures.')
  if (showPreview && scene==='project-library')
    throw new KitError('failed','The project library journey captures evidence only. Choose a renderer fixture for an interactive preview.')
  const build = await readDesktopBuild(root)
  guard()
  const shot = await capture('desktopCapture', { ...build, flow, scene, ...(showPreview && {showPreview:true}) }, signal).catch(error => {
    if (error instanceof Error && error.message === 'No desktop connected')
      throw new KitError('setup_required', 'No desktop connected')
    throw error
  })
  const pending = typeof shot.pendingPreview==='string' && /^[a-f0-9-]{36}$/i.test(shot.pendingPreview) ? shot.pendingPreview : undefined
  let keepVisible=false
  try {
    guard()
    if (shot.problem) throw new KitError('failed', shot.problem)
    const bytes = Buffer.from(shot.png, 'base64')
    if (
      bytes.length > 2_000_000 ||
      !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    )
      throw new KitError(
        'failed',
        'The native window did not return a usable screenshot.',
      )
    if (
      previous &&
      (previous.report.electron !== shot.electron ||
        JSON.stringify(previous.report.viewport) !==
          JSON.stringify(shot.viewport))
    )
      throw new KitError(
        'conflict',
        'The Electron version or viewport changed. Capture a new baseline.',
      )
    let preview: {id:string;title:string;visible:true}|undefined
    const checks=Object.values(shot.checks)
    if (showPreview && checks.length && checks.every(check=>check===true)) {
      if (!pending) throw new KitError('setup_required','Reopen an up-to-date Wolfpack Mac app to show the interactive preview.')
      guard()
      const shown=await capture('desktopPreviewShow',{id:pending},signal)
      if (shown?.id!==pending || shown.visible!==true || typeof shown.title!=='string')
        throw new KitError('failed','The Mac app did not confirm that the preview window opened.')
      guard()
      preview={id:pending,title:shown.title,visible:true}
    }
    const report = {
      capture: id,
      source,
      ...(directory!=='.' ? {directory} : {}),
      journey: scene ? scene+'-v1' : flow ? 'button-flow-v1' : 'sidebar-chat-v1',
      ...(scene ? {scene} : {}),
      ...(flow ? { flow } : {}),
      build: build.digest,
      screenshot: randomUUID(),
      viewport: shot.viewport,
      electron: shot.electron,
      measurements: shot.measurements,
      checks: shot.checks,
      ...(preview && {preview}),
      ...(shot.note && {note:shot.note}),
      ...(previous
        ? {
            before: {
              capture: baseline,
              build: previous.report.build,
              screenshot: randomUUID(),
              measurements: previous.report.measurements,
            },
          }
        : {}),
    }
    const evidence: { id: string; kind: string; bytes: Buffer }[] = [
      {
        id: randomUUID(),
        kind: 'application/json',
        bytes: Buffer.from(JSON.stringify(report)),
      },
    ]
    if (previous && report.before)
      evidence.push({
        id: report.before.screenshot,
        kind: 'image/png',
        bytes: previous.image(previous.report.screenshot),
      })
    evidence.push({ id: report.screenshot, kind: 'image/png', bytes })
    guard()
    if (preview) {
      const confirmed=await capture('desktopPreviewConfirm',{id:preview.id},AbortSignal.any([signal,AbortSignal.timeout(10000)]))
      if (confirmed?.id!==preview.id || confirmed.visible!==true)
        throw new KitError('failed','The Mac app did not confirm the interactive preview lease.')
      guard()
    }
    const expires =
      Date.now() +
      p.one('select retention from kit_settings').retention * 86400000
    p.tx(() => {
      for (const e of evidence)
        p.run(
          'insert into kit_evidence values(?,?,?,?,?,?,?)',
          e.id,
          id,
          c.member,
          c.session,
          e.kind,
          e.bytes,
          expires,
        )
    })
    keepVisible = !!preview
    return { report, artifacts: evidence.map((e) => e.id) }
  } finally {
    if (pending && !keepVisible)
      await capture('desktopPreviewClose',{id:pending},AbortSignal.timeout(3000)).catch(()=>{})
  }

}

export function desktopPublication(
  p: Pack,
  c: Principal,
  id: string,
  source: string,
) {
  const { report, image } = retainedDesktopProof(p, c, id, source)
  if (!report.before || !Object.values(report.checks).every(Boolean))
    throw new KitError(
      'failed',
      'Attach a desktop comparison with passing click and layout checks.',
    )
  const before = image(report.before.screenshot),
    after = image(report.screenshot)
  const dir = 'wolfpack-proof-' + id
  return {
    dir,
    before,
    after,
    markdown: (repo: string, commit: string) => {
      const url =
        'https://github.com/' + repo + '/blob/' + commit + '/' + dir + '/'
      const a = report.before.measurements,
        b = report.measurements
      return (
        '\n\n### Desktop verification\n\n' +
        (report.scene === 'sent-attachments' ? 'Verified the sent image preview, caption, dimensions and file attachment in the disposable Pack.' : report.flow
          ? 'Clicked ' +
            b.buttonsClicked +
            ' named buttons and verified the expected heading in the disposable Pack.'
          : 'Rivet’s sidebar button opened its chat. The wolf fit inside the button and its center was clickable. Wolf dimensions were ' +
            a.wolfWidth +
            ' × ' +
            a.wolfHeight +
            ' before and ' +
            b.wolfWidth +
            ' × ' +
            b.wolfHeight +
            ' CSS pixels after.') +
        '\n\n' +
        '| Before | After |\n| --- | --- |\n| ![Before](' +
        url +
        'before.png?raw=true) | ![After](' +
        url +
        'after.png?raw=true) |\n\n' +
        'Local renderer builds `' +
        report.before.build +
        '` and `' +
        report.build +
        '`. Electron ' +
        report.electron +
        ' at ' +
        report.viewport.width +
        ' × ' +
        report.viewport.height +
        '.'
      )
    },
  }
}
