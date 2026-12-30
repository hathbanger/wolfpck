import assert from 'node:assert/strict'
import test from 'node:test'
import { liveGithubIssues, type GithubListFilter } from '../runtime/ceremony-services.ts'
import { catalog, toolOutput } from '../runtime/toolkit/contracts.ts'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url.ts'
import { githubAuthor, githubAuthorFilter } from '../runtime/toolkit/github-author.ts'

const repo = 'example/project'
const repository = {id:'repo-id',nameWithOwner:repo,homepageUrl:null}
const signal = new AbortController().signal
const pr = {
  __typename:'PullRequest', id:'pr-id', repository:{id:repository.id}, number:17,
  title:'Upgrade a dependency', updatedAt:'2026-12-01T00:00:00Z', state:'OPEN',
  author:{__typename:'Bot', login:'dependabot'}, labels:{nodes:[]},
}

test('GitHub filters by author before paging, including unlabeled bot PRs, and exposes the identity to agents', async () => {
  const requested = {author:'dependabot[bot]',kind:'pull_request',label:'needs review',cursor:'page-two'}
  assert.deepEqual(catalog['github.issues'].input.parse(requested),requested)
  const result = await liveGithubIssues(repo, requested.cursor, undefined, signal, requested.label, 'pull_request',false,false,requested.author, async (_bin,args) => {
    assert(args.includes('q=repo:example/project is:pr is:open author:app/dependabot label:"needs review" sort:updated-desc'))
    assert(args.includes('c=page-two'))
    const query = args.find(a=>a.startsWith('query='))!
    assert.match(query,/search\(type:ISSUE/)
    assert.match(query,/author\{login __typename\}/)
    return {data:{repository,matches:{totalCount:25,pageInfo:{hasNextPage:true,endCursor:'page-three'},nodes:[{...pr,labels:{nodes:[{name:'needs review'}]}}]}}}
  })
  const parsed = toolOutput('github.issues').parse({
    ...result, repository:repo,configuredRepository:repo,tracker:'https://github.com/'+repo+'/issues',checkedAt:42,
  })
  assert.equal(result.next,'page-three')
  assert.equal(result.total,25)
  assert.deepEqual((parsed as typeof result).issues[0].author,{login:'dependabot',type:'Bot'})
  assert(externalEvidenceUrl(result.searchUrl))
  assert(!externalEvidenceUrl(result.searchUrl+'&redirect=https://example.com'))
})

test('a filtered empty search stays empty and a wrong actor or repository fails before attribution', async () => {
  const search = (nodes:unknown[]) => liveGithubIssues(repo,undefined,undefined,signal,undefined,'pull_request',false,false,'app/dependabot',async()=>({
    data:{ repository,matches:{totalCount:nodes.length,pageInfo:{hasNextPage:false},nodes} },
  }))
  assert.deepEqual((await search([])).issues,[])
  for (const other of [{author:null},{author:{login:'dependabot',__typename:'User'}},{repository:{id:'other'}}])
    await assert.rejects(search([{...pr,...other}]),/metadata disagree/)
})

test('unfiltered, triage and numbered reads preserve the reported author, including unavailable authors', async () => {
  const person = {login:'octocat',__typename:'User'}
  for (const [number,triage,author] of [[undefined,false,person],[undefined,true,null],[18,false,person]] as const) {
    const issue = {...pr,number:18,__typename:'Issue',author}
    const result = await liveGithubIssues(repo,undefined,number,signal,undefined,'issue',triage,false,undefined,async(_bin,args)=>{
      assert.match(args.find(a=>a.startsWith('query='))!,/author\{login __typename\}/)
      return {data:{repository:{...repository,item:issue,issues:{totalCount:1,pageInfo:{hasNextPage:false},nodes:[issue]}}}}
    })
    assert.deepEqual(result.issues[0].author,author ? {login:'octocat',type:'User'} : null)
  }
  assert.equal(githubAuthorFilter('@Octocat'),'octocat')
  for (const alias of ['Dependabot','@dependabot[bot]','app/Dependabot']) assert.equal(githubAuthorFilter(alias),'app/dependabot')
  assert.deepEqual(githubAuthor({login:'dependabot[bot]',type:'Bot'}),{login:'dependabot',type:'Bot'})
  assert.equal(catalog['github.issues'].input.safeParse({author:'octocat repo:other/project'}).success,false)
})

test('the backlog reads canonical dependency links and retains the reported count when any record is unavailable', async () => {
  const blocked = {...pr,number:18,__typename:'Issue',state:'OPEN',blockedBy:{totalCount:3,nodes:[
    {number:201,state:'OPEN',repository:{nameWithOwner:repo}},
    {number:72,state:'CLOSED',repository:{nameWithOwner:'another/project'}},
    null,
  ]}}
  const result = await liveGithubIssues(repo,undefined,undefined,signal,undefined,'issue',true,false,undefined,async(_bin,args)=>{
    assert.match(args.find(a=>a.startsWith('query='))!,/blockedBy\(first:20\)/)
    return {data:{repository:{...repository,issues:{totalCount:1,pageInfo:{hasNextPage:false},nodes:[blocked]}}}}
  },true)
  assert.deepEqual(result.issues[0].dependencies,{total:3,items:[
    {url:'https://github.com/'+repo.toLowerCase()+'/issues/201',state:'OPEN'},
    {url:'https://github.com/another/project/issues/72',state:'CLOSED'},
  ]})
})

test('a numbered issue evidence read returns bounded, scrubbed discussion for that issue only', async () => {
  const url = 'https://github.com/'+repo+'/issues/18#issuecomment-1'
  const note = {
    id:'comment-id',url,author:{login:'octocat'},createdAt:'2026-12-01T00:00:00Z',
    bodyText:'Use per-Pack project settings. ghp_abcdefghijklmnopqrstuvwx '+ 'x'.repeat(1400),
  }
  const read = (evidence:boolean) => liveGithubIssues(repo,undefined,18,signal,undefined,'issue',false,evidence,undefined,async (_bin,args)=>{
    assert.equal(args.some(arg=>arg.includes('recentIssueComments:comments(last:5)')),evidence)
    const issue = {
      ...pr,__typename:'Issue',number:18,comments:{nodes:[note],totalCount:1},
      recentIssueComments:{nodes:[{...note,url:url.replace('/18#','/17#')},note]},
    }
    return {data:{repository:{...repository,item:issue}}}
  })
  assert.equal((await read(false)).issues[0].recentComments,undefined)
  const result=await read(true)
  const parsed=toolOutput('github.issues').parse({
    ...result,repository:repo,configuredRepository:repo,tracker:'https://github.com/'+repo+'/issues',checkedAt:42,
  })
  const comments=(parsed as typeof result).issues[0].recentComments ?? []
  assert.equal(comments.length,1)
  assert.equal(comments[0].url,url)
  assert.equal(comments[0].by,'octocat')
  assert.equal(comments[0].excerpt.length,1200)
  assert.match(comments[0].excerpt,/Use per-Pack project settings\. \[redacted\]/)
  assert.doesNotMatch(comments[0].excerpt,/ghp_/)
})

const row = {
  ...pr, id:'row-id', author:{login:'octocat',__typename:'User'}, state:'MERGED', createdAt:'2026-11-30T00:00:00Z', mergedAt:'2026-12-01T00:00:00Z',
  isDraft:false, baseRefName:'main', headRefName:'feat/one', headRefOid:'a'.repeat(40), reviewDecision:'APPROVED',
}
const value = (args:string[],name:string) => args.find(arg=>arg.startsWith(name+'='))?.slice(name.length+1)
const agentReads = (result:object) => toolOutput('github.issues').parse({
  ...result,repository:repo,configuredRepository:repo,tracker:'https://github.com/'+repo+'/issues',checkedAt:42,
}) as Awaited<ReturnType<typeof liveGithubIssues>>

test('state, base and head list pull requests in full, without GitHub search, and say what a row leaves out', async () => {
  let sent:string[] = []
  const list = (filter:GithubListFilter,node:object=row) => liveGithubIssues(repo,undefined,undefined,signal,undefined,'pull_request',false,false,undefined,async(_bin,args)=>{
    sent = args
    return {data:{repository:{...repository,issues:{totalCount:1,pageInfo:{hasNextPage:false},nodes:[node]}}}}
  },false,filter)
  const merged = agentReads(await list({state:'merged',base:'main',head:'feat/one'}))
  assert.equal(value(sent,'b'),'main')
  assert.equal(value(sent,'h'),'feat/one')
  assert.match(value(sent,'query')!,/states:\[MERGED\].*baseRefName:\$b.*headRefName:\$h/)
  assert.equal(value(sent,'q'),undefined)
  const [found] = merged.issues
  assert.deepEqual([found.state,found.headBranch,found.head,found.merged,found.review],['MERGED','feat/one','a'.repeat(40),'2026-12-01T00:00:00Z','APPROVED'])
  assert.doesNotMatch(value(sent,'query')!,/\bbody\b/)
  assert.equal(found.references,undefined)
  assert.match(String(merged.leftOut),/files.*checks.*who merged it.*evidence=true/)
  assert.equal(found.checks,undefined)
  const open = agentReads(await list({state:'open'},{...row,state:'OPEN',mergedAt:null,mergeable:'CONFLICTING',commits:{nodes:[{commit:{statusCheckRollup:{state:'FAILURE'}}}]}}))
  assert.deepEqual([open.issues[0].mergeable,open.issues[0].checks],['CONFLICTING','FAILURE'])
  await list({state:'all'})
  assert.match(value(sent,'query')!,/states:\[OPEN,CLOSED,MERGED\]/)
})

test('a branch name is shown whole or not at all', async () => {
  const read = async (headRefName:string) => agentReads(await liveGithubIssues(repo,undefined,undefined,signal,undefined,'pull_request',false,false,undefined,
    async()=>({data:{repository:{...repository,issues:{totalCount:1,pageInfo:{hasNextPage:false},nodes:[{...row,headRefName}]}}}}),false,{state:'all'}))
  for (const name of ['dependabot/npm_and_yarn/packages/app/npm_and_yarn-d4928a4996','feat/'+'x'.repeat(190)]) {
    const result = await read(name)
    assert.equal(result.issues[0].headBranch,name)
    assert.doesNotMatch(String(result.leftOut),/headBranch/)
  }
  const secret = await read('try/npm_'+'a1'.repeat(18))
  assert.equal(secret.issues[0].headBranch,null)
  assert.match(String(secret.leftOut),/headBranch of null/)
  assert.doesNotMatch(JSON.stringify(secret),/npm_a1/)
})

test('search stays inside the chosen repositories and names one it could not read', async () => {
  let q:string|undefined
  const search = (filter:GithubListFilter,nodes:unknown[]=[row]) => liveGithubIssues(repo,undefined,undefined,signal,undefined,'pull_request',false,false,undefined,async(_bin,args)=>{
    if (value(args,'q') === undefined) {
      if (value(args,'r') === 'hidden') throw Error('Could not resolve to a Repository')
      return {data:{repository:{id:'other-id',nameWithOwner:'example/other'}}}
    }
    q = value(args,'q')
    return {data:{repository,matches:{totalCount:nodes.length,pageInfo:{hasNextPage:false},nodes}}}
  },false,filter)
  const other = {...row,id:'elsewhere',number:3,repository:{id:'other-id',nameWithOwner:'example/other'}}
  const both = agentReads(await search({state:'merged',search:'retry in:title',repositories:['example/other','example/hidden']},[{...row,repository},other]))
  assert.equal(q,'(repo:example/project OR repo:example/other) is:pr is:merged (retry in:title) sort:updated-desc')
  assert.deepEqual(both.searched,['example/project','example/other'])
  assert.deepEqual(both.unread,['example/hidden'])
  assert.deepEqual(both.issues.map((one:{url:string})=>one.url),['https://github.com/example/project/pull/17','https://github.com/example/other/pull/3'])
  assert.equal((await search({state:'closed',search:'(retry OR "try (again")'})).issues[0].state,'MERGED')
  assert.equal(q,'repo:example/project is:pr is:closed ((retry OR "try (again")) sort:updated-desc')
  for (const words of ['a) OR (b','(a','a)','"a','"a) OR (b']) await assert.rejects(search({search:words}),/Close every bracket and quote/)
  await assert.rejects(search({state:'all',search:'retry'},[other]),/metadata disagree/)
  await assert.rejects(search({state:'open',search:'retry'}),/metadata disagree/)
  for (const words of ['repo:someone/private','x org:acme','-user:me','(owner:me)','ORG : acme']) await assert.rejects(search({search:words}),/qualifiers out of search/)
  for (const input of [{base:'main repo:a/b'},{head:'x"y'},{search:' '}]) assert.equal(catalog['github.issues'].input.safeParse(input).success,false)
})

test('@me asks for the signed-in account, not for a person called me', async () => {
  let q:string|undefined
  const result = await liveGithubIssues(repo,undefined,undefined,signal,undefined,'pull_request',false,false,'@me',async(_bin,args)=>{
    q = value(args,'q')
    return {data:{repository,matches:{totalCount:1,pageInfo:{hasNextPage:false},nodes:[{...row,repository}]}}}
  },false,{state:'merged'})
  assert.equal(q,'repo:example/project is:pr is:merged author:@me sort:updated-desc')
  assert.equal(result.issues[0].author?.login,'octocat')
})
