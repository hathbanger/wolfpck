import assert from 'node:assert/strict'
import test from 'node:test'
import { liveGithubIssues } from '../runtime/ceremony-services.ts'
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
