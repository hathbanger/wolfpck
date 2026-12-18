import { babysittingView } from './babysitting-view.ts'
import { watchDeskView } from './watch-desk-view.ts'
import { queueView } from './issue-queue-view.ts'
import type { Package } from './compiler.ts'

const empty = { type: 'object' },
  str = { type: 'string' },
  strings = { type: 'array', items: str }
const countTool: Package['tools'][number] = {
  name: 'count',
  description: 'Count records in the current scoped view.',
  writes: false,
  visibility: 'both',
  input: empty,
  output: { type: 'integer' },
  code: 'function handle(ctx,input){return {value:ctx.records.length}}',
}
const base = {
  api: 1 as const,
  stateSchema: empty,
  initialState: {},
  tools: [countTool],
  tests: [{ tool: 'count', input: {}, expected: 1 }],
}
const viewStart = `function View({records,status,jobs,preferences,savePreferences,select,selected,invoke}){
 const [error,setError]=React.useState('');
 const run=fn=>Promise.resolve().then(fn).catch(e=>setError(e.message));
 const pick=id=>run(()=>select(id));
 const pref=(key,value)=>run(()=>savePreferences({...preferences,[key]:value}));
 const checked=status.filter(s=>s.includes(' · checked '));
 const alerts=<>{status.filter(s=>s!=='Preview · fixture data'&&!checked.includes(s)).map(s=><p className="status" key={s}>{s}</p>)}{checked.length>0&&<details className="source-times"><summary>Last checked</summary>{checked.map(s=><small key={s}>{s}</small>)}</details>}{error&&<p role="alert">{error}</p>}</>;
`
// The filter key resets the page when the user switches sources or watch views.
const recordPage = `
 const changeList = patch => run(async () => {
   if (selected) await select(null);
   await savePreferences({...preferences, ...patch});
 });
 const filterBy = (key, value) => changeList({[key]: value, pageIndex: 0, pageFilter: ''});
 function pageOf(items, filter) {
   const size = 8;
   const last = Math.max(0, Math.ceil(items.length / size) - 1);
   const index = preferences.pageFilter === filter && Number.isInteger(preferences.pageIndex) ? Math.max(0, Math.min(last, preferences.pageIndex)) : 0;
   const start = index * size;
   const move = index => changeList({pageFilter: filter, pageIndex: index});
   const pager = last > 0 && <nav className="pager" aria-label="Result pages">
     <button type="button" aria-label="Previous page" disabled={index === 0} onClick={() => move(index - 1)}>‹</button>
     <span aria-live="polite">{start + 1}–{Math.min(start + size, items.length)} of {items.length}</span>
     <button type="button" aria-label="Next page" disabled={index === last} onClick={() => move(index + 1)}>›</button>
   </nav>;
   return {rows: items.slice(start, start + size), pager};
 }
`
const desk: Package = {
  ...base,
  id: 'pr-desk',
  title: 'PR Desk',
  description:
    'Pull requests your Pack is watching, their checks and the next decision.',
  capabilities: ['watches', 'tasks'],
  fixtures: [
    {
      id: 'fixture:pr',
      title: 'Improve installation instructions',
      source: 'GitHub',
      repository: 'example/demo',
      baseBranch: 'staging',
      totalComments: 4,
      kind: 'pull_request',
      number: 24,
      watch: 'watching',
      state: 'OPEN',
      ci: 'PENDING',
      next: 'Waiting for CI',
      head: 'a10dc31',
      review: 'REVIEW_REQUIRED',
      owner: 'Example agent',
      coverage: 'First page',
      events: [],
    },
  ],
  ui: watchDeskView,
}
const babysitting: Package = {
  ...desk,
  id: 'babysitting',
  ui: babysittingView,
  title: 'Babysitting',
  description: 'Follow issues and automatically address review feedback and failing checks on watched pull requests.',
  watchItems: 'all',
  fixtures: [
    { ...desk.fixtures[0], id:'fixture:feedback', number:21, care:{group:'care',summary:'Working on review feedback'}, title:'Align the release notes with the new install flow', review:'CHANGES_REQUESTED', threads:2, kind:'pull_request', feedback:{id:1,detail:'New review from @nova'} },
    { ...desk.fixtures[0], id:'fixture:ci', number:32, care:{group:'care',summary:'Queued · failing checks'}, baseBranch:'main', totalComments:0, title:'Retry interrupted uploads', ci:'FAILURE', requiredChecks:{base:'main',head:desk.fixtures[0].head,complete:true,checkedAt:0,checks:[{name:'Integration tests',state:'FAILURE',failedSteps:['Retry after disconnect']}],workflows:[]}, checks:[{name:'Integration tests',state:'FAILURE',required:true},{name:'Typecheck',state:'SUCCESS'},{name:'Docs',state:'SKIPPED'}], failed:['Integration tests'], kind:'pull_request' },
    { ...desk.fixtures[0], id:'fixture:issue', number:48, title:'Document the invite flow', kind:'issue', ci:'', review:'' },
    { ...desk.fixtures[0], id:'fixture:done', number:18, title:'Fix the empty inbox', kind:'pull_request', state:'MERGED', watch:'finished' },
  ],
  tests: [{ tool:'count', input:{}, expected:4 }],
}
const issues: Package = {
  ...base,
  id: 'issue-queue',
  title: 'Issue Queue',
  description:
    'GitHub and Sentry issues with direct evidence and investigation actions.',
  capabilities: ['github', 'sentry', 'tasks'],
  fixtures: [
    {
      id: 'fixture:issue',
      title: 'Retry message is unclear',
      source: 'GitHub',
      label: '#18',
      state: 'OPEN',
      detail: 'Contributor report in the sample project.',
      revision: 'example-v1',
      links: [],
    },
  ],
  ui: viewStart + recordPage + queueView,
}
const favorite: Package['tools'][number] = {
  name: 'set_favorite',
  description: 'Save or remove a scoped image version in Favorites.',
  visibility: 'both',
  writes: true,
  input: {
    type: 'object',
    properties: { id: str, on: { type: 'boolean' } },
    required: ['id', 'on'],
  },
  output: strings,
  code: `function handle({records,state},input){if(!records.some(r=>r.id===input.id))throw Error('Select an available image version.');const set=new Set(state.favorites);if(input.on)set.add(input.id);else set.delete(input.id);const favorites=[...set];return {value:favorites,state:{...state,favorites}}}`,
}
const collect: Package['tools'][number] = {
  name: 'collect',
  description: 'Save selected image versions in a named collection.',
  visibility: 'both',
  writes: true,
  input: {
    type: 'object',
    properties: { name: str, ids: strings },
    required: ['name', 'ids'],
  },
  output: str,
  code: `function handle({records,state},{name,ids}){if(!name.trim()||name.length>70||ids.some(id=>!records.some(r=>r.id===id)))throw Error('Choose available image versions and a collection name.');return {value:name,state:{...state,collections:[...state.collections.filter(c=>c.name!==name),{name,ids:[...new Set(ids)]}]}}}`,
}
export const galleryFixtures = [
  {
    id: 'fixture:poster@1',
    title: 'Dawn studies',
    source: 'Example asset',
    revision: '1',
    tone: '#b88379',
    parent: null,
  },
  {
    id: 'fixture:poster@2',
    title: 'Dawn studies',
    source: 'Example asset',
    revision: '2',
    tone: '#955d6a',
    parent: 'fixture:poster@1',
  },
]
const gallery: Package = {
  ...base,
  id: 'image-gallery',
  title: 'Image Gallery',
  description:
    'Compare asset versions, save favorites and discuss a selection.',
  capabilities: ['gallery', 'state', 'tasks'],
  stateSchema: {
    type: 'object',
    properties: {
      favorites: strings,
      collections: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name: str, ids: strings },
          required: ['name', 'ids'],
        },
      },
    },
    required: ['favorites', 'collections'],
  },
  initialState: { favorites: [], collections: [] },
  fixtures: galleryFixtures,
  tools: [
    countTool,
    favorite,
    collect,
    {
      name: 'library',
      description: 'Read favorites and collections.',
      input: empty,
      output: { type: 'object', additionalProperties: true },
      visibility: 'both',
      writes: false,
      code: 'function handle(ctx){return {value:ctx.state}}',
    },
  ],
  tests: [
    {
      tool: 'set_favorite',
      input: { id: 'fixture:poster@1', on: true },
      expected: ['fixture:poster@1'],
    },
    {
      tool: 'collect',
      input: { name: 'Ideas', ids: ['fixture:poster@1'] },
      expected: 'Ideas',
    },
  ],
  ui:
    viewStart +
    `
 const [library,setLibrary]=React.useState({favorites:[],collections:[]}),[compare,setCompare]=React.useState([]),[name,setName]=React.useState('');
 React.useEffect(()=>{run(()=>invoke('library',{}).then(setLibrary))},[]);
 const toggle=r=>run(async()=>{const favorites=await invoke('set_favorite',{id:r.id,on:!library.favorites.includes(r.id)});setLibrary({...library,favorites})});
 const save=()=>run(async()=>{await invoke('collect',{name,ids:compare});setLibrary(await invoke('library',{}));setName('')});
 const shown=preferences.collection?records.filter(r=>preferences.collection==='Favorites'?library.favorites.includes(r.id):library.collections.find(c=>c.name===preferences.collection)?.ids.includes(r.id)):records;
 return <main className="gallery-list"><header><h1>Image Gallery</h1></header>{alerts}<select aria-label="Collection" value={preferences.collection||''} onChange={e=>pref('collection',e.target.value)}><option value="">All versions</option><option>Favorites</option>{library.collections.map(c=><option key={c.name}>{c.name}</option>)}</select>
 {shown.map(r=>{
   const identity=r.title+' · v'+r.revision+(r.id==='asset:'+r.revision?'':' ('+r.id+')');
   const favoriteLabel=library.favorites.includes(r.id)?'Remove favorite':'Favorite';
   return <article key={r.id}>
     <button className="row" aria-label={identity+' · '+r.source+(r.parent?' · Variation':'')} onClick={()=>pick(r.id)}>{r.image&&<img src={r.image} alt={r.title}/>}<strong>{r.title} · v{r.revision}</strong><small title={r.parent?'Derived from '+r.parent:undefined}>{r.source}{r.parent?' · Variation':''}</small></button>
     <button aria-label={favoriteLabel+' '+identity} onClick={()=>toggle(r)}>{favoriteLabel}</button>
     <label><input type="checkbox" aria-label={'Compare '+identity} checked={compare.includes(r.id)} onChange={e=>setCompare(e.target.checked?[...compare,r.id]:compare.filter(x=>x!==r.id))}/>Compare</label>
   </article>;
 })}
 {compare.length>0&&<section><h2>Selected versions</h2>{records.filter(r=>compare.includes(r.id)).map(r=><figure key={r.id}>{r.image&&<img src={r.image} alt={r.title}/>}<figcaption>{r.title} · v{r.revision}</figcaption></figure>)}<input placeholder="Collection name" value={name} onChange={e=>setName(e.target.value)}/><button disabled={!name.trim()} onClick={save}>Save collection</button></section>}</main>}`,
}
export const templates: Record<string, Package> = {
  'pr-desk': desk,
  babysitting,
  'issue-queue': issues,
  'image-gallery': gallery,
}
