import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { version as runtimePrettierVersion } from 'prettier-runtime'
import { prettierWarnings } from '../runtime/toolkit/github-repository.ts'
import { formatEditedFiles, formatPrFiles } from '../runtime/toolkit/pr-format.ts'
import { applyEdits } from '../runtime/toolkit/pull-request.ts'

test('formatter diagnostics keep only regular source paths and discard terminal escapes and duplicates',() => {
  const warning = '2026-12-02T05:27:26.6926953Z \x1b[33m[warn]\x1b[0m scripts/test.mjs'
  assert.deepEqual(prettierWarnings([warning,warning,'[warn] ../../secrets.env','[warn] Code style issues found.','a token'].join('\n')),['scripts/test.mjs'])
})

test('PR formatting honors ignores and refuses executable configs, mismatched versions and symlinks',async () => {
  const dir=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'pr-format-')))
  const files=['test.mjs','ignored.js'].map(filename=>({filename,status:'modified'}))
  const run=()=>formatPrFiles(dir,files,[],new AbortController().signal)
  try {
    await fs.writeFile(join(dir,'package.json'),'{"devDependencies":{"prettier":"3.9.6"}}')
    await fs.writeFile(join(dir,'.prettierignore'),'ignored.js\n')
    await fs.writeFile(join(dir,'.prettierrc'),'{"semi":false}')
    for (const f of files) await fs.writeFile(join(dir,f.filename),'const x=1\n')
    assert.deepEqual((await run()).paths,['test.mjs'])
    assert.equal(await fs.readFile(join(dir,'ignored.js'),'utf8'),'const x=1\n')
    await fs.writeFile(join(dir,'prettier.config.cjs'),'throw Error("never executed")')
    await assert.rejects(run(),/configuration/)
    await fs.unlink(join(dir,'prettier.config.cjs'))
    await fs.writeFile(join(dir,'package.json'),'{"devDependencies":{"prettier":"2.0.0"}}')
    await assert.rejects(run(),/Prettier 2.0.0 is required/)
    await fs.writeFile(join(dir,'package.json'),'{"devDependencies":{"prettier":"3.9.6"}}')
    await fs.unlink(join(dir,'test.mjs'))
    await fs.symlink(join(dir,'ignored.js'),join(dir,'test.mjs'))
    await assert.rejects(run())
    assert.equal(await fs.readFile(join(dir,'ignored.js'),'utf8'),'const x=1\n')
  } finally { await fs.rm(dir,{recursive:true,force:true}) }
})

test('a different project-pinned Prettier runs from Homebase in isolation', {skip:process.platform!=='darwin'}, async () => {
  const dir=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'pr-homebase-format-')))
  try {
    const homebase = process.cwd()
    const manifest = JSON.parse(await fs.readFile(join(homebase, 'package.json'), 'utf8'))
    const version = manifest.devDependencies.prettier
    assert.match(version, /^\d+\.\d+\.\d+$/)
    assert.notEqual(version, runtimePrettierVersion)
    await fs.writeFile(join(dir, 'package.json'), JSON.stringify({devDependencies: {prettier: version}, prettier: {semi: false}}))
    await fs.writeFile(join(dir,'test.mjs'),'const x=1\n')
    const result=await formatPrFiles(dir,[{filename:'test.mjs',status:'modified'}],[],new AbortController().signal,homebase)
    assert.deepEqual(result.paths,['test.mjs'])
    assert.equal(await fs.readFile(join(dir,'test.mjs'),'utf8'),'const x = 1\n')
    assert.ok(result.checks[0].includes(`Prettier ${version} verified`))
  } finally { await fs.rm(dir,{recursive:true,force:true}) }
})

test('a file that names a credential is formatted unless that would reveal hidden text', async () => {
  const dir=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'pr-protected-format-')))
  const path='protected.mjs'
  const named="const headers = {'x-api-key': apiKey, on:1}\nconst env = {EXAMPLE_API_KEY: '', secret: 'fixture_value'}\nconst feature = false;\n"
  const formatted='const headers = { "x-api-key": apiKey, on: 1 };\nconst env = { EXAMPLE_API_KEY: "", secret: "fixture_value" };\nconst feature = true;\n'
  const revealing="const password = on?'fixture_one':'fixture_two'\n"
  const signal=new AbortController().signal
  try {
    await fs.writeFile(join(dir,'package.json'),JSON.stringify({
      devDependencies:{prettier:'3.9.6'},scripts:{'format:check:changed':'prettier --check'},
    }))
    await fs.writeFile(join(dir,path),named)
    await fs.writeFile(join(dir,'revealing.mjs'),revealing)
    await fs.writeFile(join(dir,'ordinary.mjs'),'const x=1;\n')
    await applyEdits(dir,[{path,before:'feature = false',after:'feature = true'}])
    const checks=await formatEditedFiles(dir,[path,'revealing.mjs','ordinary.mjs'],signal)
    assert.match(checks[0],/Formatting left to repository CI for revealing\.mjs/)
    assert.match(checks[1],/verified 2 changed file/)
    assert.equal(await fs.readFile(join(dir,path),'utf8'),formatted)
    assert.equal(await fs.readFile(join(dir,'ordinary.mjs'),'utf8'),'const x = 1;\n')
    await fs.writeFile(join(dir,path),named)
    const asked=await formatPrFiles(dir,[{filename:path,status:'modified'}],[path],signal)
    assert.deepEqual(asked.paths,[path])
    assert.equal(asked.checks.join().includes('fixture_value'),false)
    await assert.rejects(formatPrFiles(dir,[{filename:'revealing.mjs',status:'modified'}],[],signal),(error: Error) =>
      /would reveal protected text.*as edits instead/.test(error.message) && !error.message.includes('fixture_'))
    assert.equal(await fs.readFile(join(dir,'revealing.mjs'),'utf8'),revealing)
  } finally { await fs.rm(dir,{recursive:true,force:true}) }
})
