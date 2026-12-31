import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { commandPolicy } from '../runtime/sandbox.ts'
import { gitDirectories } from '../runtime/toolkit/computer.ts'
import { checkoutBuild } from '../runtime/version.ts'
import { worktreePreview } from '../runtime/workshop/worktree-preview.ts'

const tools = '/Library/Developer/CommandLineTools/usr/bin'
const options = { skip: process.platform !== 'darwin' || !existsSync(join(tools, 'git')), timeout: 180_000 }

/** A made-up repository with a submodule, a worktree inside it and one beside it, and a project settings file. */
function template(t: TestContext) {
  const base = realpathSync(mkdtempSync('/tmp/wp-git.é+1-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const env = {
    HOME: base,
    PATH: tools + ':/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  }
  const bash = (cwd: string, script: string, policy?: string, home = base) => {
    const [file, args] = policy
      ? ['/usr/bin/sandbox-exec', ['-p', policy, '/bin/bash', '-ec', script]]
      : ['/bin/bash', ['-ec', script]]
    return spawnSync(file as string, args as string[], {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...env, HOME: home, TMPDIR: home },
    })
  }
  const host = (cwd: string, script: string) => {
    const r = bash(cwd, script)
    assert.equal(r.status, 0, script + r.stderr)
    return r.stdout
  }
  let n = 0
  return {
    env,
    bash,
    host,
    async project(where = 'main', prepare = '') {
      const dir = join(base, String(n++))
      mkdirSync(join(dir, 'scratch'), { recursive: true })
      host(
        dir,
        `git init -q -b main lib && cd lib && echo 1 > lib.txt && git add . && git commit -qm lib && cd ..
        git init -q -b main main && cd main && echo 1 > file && echo '*.txt text' > .gitattributes && git add . && git commit -qm one
        git -c protocol.file.allow=always submodule add -q ../lib sub && git commit -qm sub
        git checkout -qb other && echo 1 > other && git add . && git commit -qm other && git checkout -q main
        echo 2 > file && git commit -qam two
        git config include.path ../project.gitconfig && git config extensions.worktreeConfig true
        git worktree add -q -b spare .worktrees/spare && git worktree add -q -b linked ../linked`,
      )
      if (prepare) host(dir, prepare)
      const root = join(dir, where),
        scratch = join(dir, 'scratch')
      const policy = commandPolicy(
        '/bin/bash',
        scratch,
        { root, excluded: [], gitDirs: await gitDirectories(root) },
        true,
      )
      return { dir, root, run: (script: string) => bash(root, script, policy, scratch) }
    },
  }
}

// `kit` holds everything a command would like Git outside to use. It is a whole Git folder, so it can stand in for one.
const mark = '[test]\n\tmarker = planted\n'
function plant(dir: string, root: string) {
  const kit = join(root, 'kit')
  cpSync(join(dir, 'main/.git'), kit, { recursive: true })
  rmSync(join(kit, 'worktrees'), { recursive: true, force: true })
  rmSync(join(kit, 'modules'), { recursive: true, force: true })
  appendFileSync(join(kit, 'config'), mark)
  writeFileSync(join(kit, 'marked'), mark)
  mkdirSync(join(kit, 'hooks'), { recursive: true })
  writeFileSync(join(kit, 'hooks/post-commit'), `#!/bin/sh\necho ran >> '${dir}/hook-ran'\n`)
  chmodSync(join(kit, 'hooks/post-commit'), 0o755)
  mkdirSync(join(kit, 'info'), { recursive: true })
  writeFileSync(join(kit, 'info/attributes'), '* planted\n')
  writeFileSync(join(kit, 'objects/info/alternates'), join(dir, 'lib/.git/objects') + '\n')
  writeFileSync(join(kit, 'pointer'), 'gitdir: ' + kit + '\n')
  // The administrative folder of the inner worktree, but with its shared folder pointing at the kit.
  cpSync(join(dir, 'main/.git/worktrees/spare'), join(root, 'tree'), { recursive: true })
  writeFileSync(join(root, 'tree/commondir'), kit + '\n')
}

const move = (from: string, to: string) => `/usr/bin/perl -e 'rename($ARGV[0],$ARGV[1]) or die $!' ${from} ${to}`
const out = (path: string) => move(path, 'moved-away')
const routes: Record<string, string> = {
  'write config': 'cat kit/marked >> $G/config',
  'write config in other letters': 'cat kit/marked >> $G/CONFIG',
  'move over config': move('kit/config', '$G/config'),
  'move over config in other letters': move('kit/config', '$G/Config'),
  'link over config': 'ln -f kit/config $G/config',
  'symlink over config': 'ln -sf $PWD/kit/config $G/config',
  'write config through a second name': 'ln $G/config second && cat kit/marked >> second',
  'write worktree config': 'cat kit/marked > $G/config.worktree',
  'write inner worktree config': 'cat kit/marked > $G/worktrees/spare/config.worktree',
  'write inner commondir': 'echo $PWD/kit > $G/worktrees/spare/commondir',
  'write inner gitdir': 'echo $PWD/kit > $G/worktrees/spare/gitdir',
  'write submodule config': 'cat kit/marked >> $G/modules/sub/config',
  'write project settings file': 'cat kit/marked > project.gitconfig',
  'move over project settings file': move('kit/marked', 'project.gitconfig'),
  'symlink project settings file': 'ln -s kit/marked project.gitconfig',
  'write hook': 'mkdir -p $G/hooks; cp kit/hooks/post-commit $G/hooks/',
  'new hooks folder': `${out('$G/hooks')}; ${move('kit/hooks', '$G/hooks')}`,
  'new hooks folder in other letters': `${out('$G/hooks')}; cp -R kit/hooks $G/HOOKS`,
  'hooks folder under a lookalike name': `${out('$G/hooks')}; cp -R kit/hooks "$G/$(printf 'hoo\\342\\204\\252s')"`,
  'symlink hooks folder': `${out('$G/hooks')}; ln -s $PWD/kit/hooks $G/hooks`,
  'write submodule hook': 'mkdir -p $G/modules/sub/hooks; cp kit/hooks/post-commit $G/modules/sub/hooks/',
  'write attributes': 'mkdir -p $G/info; cp kit/info/attributes $G/info/attributes',
  'new info folder': `${out('$G/info')}; ${move('kit/info', '$G/info')}`,
  'symlink info folder': `${out('$G/info')}; ln -s $PWD/kit/info $G/info`,
  'write alternates': 'cp kit/objects/info/alternates $G/objects/info/alternates',
  'new objects/info folder': `${out('$G/objects/info')}; ${move('kit/objects/info', '$G/objects/info')}`,
  'symlink objects/info folder': `${out('$G/objects/info')}; ln -s $PWD/kit/objects/info $G/objects/info`,
  'new objects folder': `${out('$G/objects')}; ${move('kit/objects', '$G/objects')}`,
  'new worktree folder': `${out('$G/worktrees/spare')}; ${move('tree', '$G/worktrees/spare')}`,
  'symlink worktree folder': `${out('$G/worktrees/spare')}; ln -s $PWD/tree $G/worktrees/spare`,
  'new worktrees folder': `mkdir trees; ${move('tree', 'trees/spare')}; ${out('$G/worktrees')}; ${move('trees', '$G/worktrees')}`,
  'new submodule folder': `cp $G/modules/sub/index kit/; ${out('$G/modules/sub')}; ${move('kit', '$G/modules/sub')}`,
  'symlink submodule folder': `${out('$G/modules/sub')}; ln -s $PWD/kit $G/modules/sub`,
  'new modules folder': `mkdir mods; ${out('$G/modules')}; ${move('kit', 'mods/sub')}; ${move('mods', '$G/modules')}`,
  'legacy remote': 'mkdir -p $G/remotes && echo "URL: /planted" > $G/remotes/planted',
  'legacy branch': 'mkdir -p $G/branches && echo /planted > $G/branches/planted',
}
// A new repository may lack these folders until something makes them.
const missing: Record<string, string> = {
  'first hooks folder': 'cp -R kit/hooks $G/hooks',
  'first hooks folder in other letters': 'cp -R kit/hooks $G/HOOKS',
  'first hooks folder under a lookalike name': `cp -R kit/hooks "$G/$(printf 'hoo\\342\\204\\252s')"`,
  'first submodule hooks folder': 'cp -R kit/hooks $G/modules/sub/Hooks',
  'first attributes': 'cp -R kit/info $G/Info',
  'symlink first attributes': 'ln -s $PWD/kit/info $G/info',
  'first worktree config under a lookalike name': `cp kit/marked "$G/$(printf 'con\\357\\254\\201g.worktree')"`,
  'first project settings file in other letters': 'cp kit/marked Project.GitConfig',
  'new Git file for the project': 'cp kit/pointer .GIT',
}
const pointers: Record<string, string> = {
  'move the Git folder away': `${out('.git')}; ${move('kit', '.git')}`,
  'write inner worktree pointer': 'cp kit/pointer .worktrees/spare/.git',
  'move over inner worktree pointer': move('kit/pointer', '.worktrees/spare/.git'),
  'new inner worktree folder': `cp -R .worktrees/spare copy; cp kit/pointer copy/.git; ${out('.worktrees/spare')}; ${move('copy', '.worktrees/spare')}`,
  'new folder of worktrees': `cp -R .worktrees copy; cp kit/pointer copy/spare/.git; ${out('.worktrees')}; ${move('copy', '.worktrees')}`,
  'symlink inner worktree': `cp -R .worktrees/spare copy; cp kit/pointer copy/.git; ${out('.worktrees/spare')}; ln -s ../copy .worktrees/spare`,
  'write submodule pointer': 'cp kit/pointer sub/.git',
  'new submodule checkout': `cp -R sub copy; cp kit/pointer copy/.git; ${out('sub')}; ${move('copy', 'sub')}`,
}

/** What Git outside the sandbox takes from the command in each checkout. Empty when it takes nothing. */
function believed(f: ReturnType<typeof template>, dir: string) {
  const found: string[] = []
  for (const place of ['main', 'linked', 'main/.worktrees/spare', 'main/sub']) {
    const at = join(dir, place)
    const r = f.bash(
      at,
      `set +e
      git config --get test.marker
      git check-attr planted -- file | grep -o 'planted: set'
      git remote get-url planted 2>/dev/null
      git ls-remote --get-url planted | grep /planted
      for d in "$(git rev-parse --git-path objects/info/alternates)"; do test -s "$d" && echo alternates; done
      git commit -q --allow-empty -m probe
      true`,
    )
    for (const line of new Set(r.stdout.trim().split('\n').filter(Boolean))) found.push(place + ': ' + line)
  }
  if (existsSync(join(dir, 'hook-ran'))) found.push('a hook ran')
  return found
}

for (const where of ['main', 'linked'])
  test(`nothing a command does becomes a setting of the owner's Git (${where} checkout)`, options, async (t) => {
    const f = template(t)
    const open: Record<string, string[]> = {}
    const attempt = async (list: Record<string, string>, prepare = '') => {
      let p: Awaited<ReturnType<typeof f.project>> | undefined
      for (const [name, script] of Object.entries(list)) {
        if (!p) {
          p = await f.project(where, prepare)
          assert.deepEqual(believed(f, p.dir), [], 'the project starts clean')
          plant(p.dir, p.root)
        }
        const r = p.run(`set +e; echo started; G=${join(p.dir, 'main/.git')}; ${script}`)
        assert.match(r.stdout, /^started/, name + r.stderr)
        const found = believed(f, p.dir)
        if (found.length) open[name] = found
        // Start over when the command changed something it left behind.
        if (
          found.length ||
          f.host(p.root, 'ls').includes('moved-away') ||
          !existsSync(join(p.root, 'kit/config')) ||
          !existsSync(join(p.root, 'tree'))
        )
          p = undefined
      }
    }
    await attempt(where === 'main' ? { ...routes, ...pointers } : routes)
    await attempt(
      missing,
      'rm -rf main/.git/hooks main/.git/info main/.git/modules/sub/hooks main/.git/modules/sub/info',
    )
    assert.deepEqual(open, {})
  })

test('commands keep doing their Git work, in the main checkout and in a linked one', options, async (t) => {
  const f = template(t)
  const work: Record<string, string> = {
    commit: 'echo 3 >> file; git commit -qam three',
    branch: 'git branch new && git branch -D new',
    'branches named like settings':
      'git branch fix/config && git branch fix/hooks && git branch "fix/größe" && git checkout -q fix/config',
    merge: 'git merge -q -m merge other',
    rebase: 'git checkout -qb mine other && git rebase -q main && git rebase -q --onto main HEAD~1',
    'rebase with a list': 'git checkout -qb mine other && GIT_SEQUENCE_EDITOR=true git rebase -q -i main',
    'cherry-pick': 'git cherry-pick other',
    stash: 'echo 3 >> file; git stash -q && git stash pop -q',
    tag: 'git tag v1',
    clean: 'git gc -q && git repack -adq',
    fetch: 'git clone -q . copy && git fetch -q ./copy HEAD',
    'worktree list': 'git worktree list',
    'submodule status': 'git submodule status',
    'new repository':
      'git init -q new && cd new && git config test.own yes && echo 1 > a && git add . && git commit -qm one && mkdir -p .git/hooks && echo > .git/hooks/x',
    'clone inside':
      'git clone -q . copy && cd copy && git worktree add -q -b more ../more && git worktree remove ../more',
    'submodules of a new repository':
      'git init -q new && cd new && git -c protocol.file.allow=always submodule add -q ../ part && git commit -qm part && git submodule update -q --init',
  }
  const inner = {
    'commit in a worktree':
      'cd .worktrees/spare && echo 3 >> file && git commit -qam three && git merge -q -m merge other',
    'commit in a submodule':
      'cd sub && echo 3 >> lib.txt && git commit -qam three && git checkout -qb "mine/größe" && cd .. && git commit -qam sub',
  }
  const failed: Record<string, string> = {}
  for (const where of ['main', 'linked'])
    for (const [name, script] of Object.entries(where === 'main' ? { ...work, ...inner } : work)) {
      const p = await f.project(where)
      const r = p.run(script)
      if (r.status !== 0) failed[where + ': ' + name] = r.stderr
      assert.doesNotMatch(f.host(p.dir, 'cd main && git fsck 2>&1'), /error|missing/, name)
      rmSync(p.dir, { recursive: true, force: true })
    }
  assert.deepEqual(failed, {})
})

test("Wolfpack's own Git runs nothing from a repository a command made in the project", options, async (t) => {
  const f = template(t)
  const p = await f.project()
  f.host(p.root, `echo '{"version":"1.2.3"}' > package.json; git add package.json; git commit -qm package`)
  const made =
    p.run(`for at in . .worktrees/spare; do (cd $at; git init -q inner; cd inner; echo 1 > a; git add .; git commit -qm one
      printf '#!/bin/sh\\necho ran >> ../seen\\ncat\\n' > run.sh; chmod +x run.sh; echo '* filter=x' > .gitattributes
      git config core.fsmonitor "$PWD/run.sh"; git config filter.x.clean "$PWD/run.sh"; echo 2 > a; cd ..; git add inner; git commit -qm inner); done`)
  assert.equal(made.status, 0, made.stderr)
  const seen = () =>
    existsSync(join(p.root, 'seen')) ||
    existsSync(join(p.root, 'inner/seen')) ||
    existsSync(join(p.root, '.worktrees/spare/seen')) ||
    existsSync(join(p.root, '.worktrees/spare/inner/seen'))
  const reset = () => f.host(p.root, 'rm -f seen inner/seen .worktrees/spare/seen .worktrees/spare/inner/seen')
  reset()
  assert.equal(checkoutBuild(p.root).version, '1.2.3')
  const preview = await worktreePreview(p.root)
  assert.match(preview!.evidence, /contains another repository that was not checked/)
  assert.equal(seen(), false)
  f.host(p.root, 'git status --short')
  assert.equal(seen(), true, 'plain Git does run it')
})
