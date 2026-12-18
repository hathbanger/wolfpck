// The CSS and component source are bundled into each immutable Agent App version.
const styles = `
.bs {--accent:#296d59;--accent-bg:#edf5ef;--subtle:#f6f7f4;--warn:#956121;--critical:#a2443e;max-width:none;padding:0;line-height:1.4}
[data-theme=dark] .bs {--accent:#93ceb6;--accent-bg:#283a31;--subtle:#232621;--warn:#e4b374;--critical:#f39f96}
.bs * {min-width:0}
.bs :is(button,input,select):focus-visible {outline:2px solid var(--accent);outline-offset:1px}
.bs button,.bs select,.bs input {font-size:12px;line-height:1.4}
.bs-toolbar {padding:7px 12px;border-bottom:1px solid var(--line);display:flex;gap:6px 10px;align-items:center;flex-wrap:wrap}
.bs-toolbar nav {margin:0;gap:1px}
.bs-toolbar nav button {border:0;background:transparent;border-radius:5px;padding:4px 6px;color:var(--muted)}
.bs-toolbar nav button[aria-pressed=true] {background:var(--tint);color:var(--fg)}
.bs-toolbar nav small {font-size:10px;margin-left:4px;color:inherit}
.bs-toolbar input {margin-left:auto;width:8em;flex:1 1 65px;max-width:13em;padding:4px 7px}
.bs-toolbar select,.bs-mobile select {max-width:100%;padding:4px 6px}
.bs-summary {padding:7px 12px 0;font-size:11px;color:var(--muted);display:flex;gap:7px;align-items:baseline;flex-wrap:wrap}
.bs-summary b {font-weight:600;color:var(--fg)}
.bs-summary time {margin-left:auto}
.bs-rail {padding:10px 12px 12px;overflow-wrap:anywhere}
.bs-card {border:1px solid var(--line);border-radius:8px;margin:0 0 6px}
.bs-card-meta {display:flex;flex-wrap:wrap;gap:3px 12px;padding:3px 7px 7px;color:var(--muted);font-size:11px}
.bs-card-activity {flex-basis:100%}
.bs-rail h3,.bs-section h3 {font-size:12px;line-height:1.4;font-weight:650;margin:0}
.bs-rail h3 {display:flex;align-items:center;gap:5px;margin:7px 3px 4px;color:var(--muted);font-size:11px}
.bs-rail section:first-child h3 {margin-top:0}
.bs-dot {display:inline-block;width:6px;height:6px;flex:none;border-radius:50%;background:var(--accent)}
.bs-dot[data-tone=quiet]{background:var(--muted)}.bs-dot[data-tone=critical]{background:var(--critical)}
.bs-rail h3 small {margin-left:auto;font-size:10px}
.bs .bs-pick {width:100%;text-align:left;border:1px solid transparent;border-radius:7px;display:grid;gap:3px;background:none;padding:7px 6px}
.bs .bs-pick:hover {background:var(--subtle)}
.bs .bs-pick[aria-pressed=true] {border-color:var(--line);background:var(--accent-bg);box-shadow:inset 2px 0 var(--accent)}
.bs-pick b {font-size:12px;line-height:1.32;font-weight:580;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bs-pick small,.bs-pick .bs-ref {font-size:10.5px;color:var(--muted);font-weight:450}
.bs-pick[aria-pressed=true] .bs-ref {color:var(--accent);font-weight:650}
.bs-inspector {padding:10px clamp(7px,2.5vw,16px) 13px;border-top:1px solid var(--line)}
.bs-identity {display:flex;align-items:baseline;gap:4px 7px;flex-wrap:wrap;font-size:10.5px;color:var(--muted)}
.bs-identity b {color:var(--accent);font-size:11px;white-space:nowrap}
.bs h1 {font-size:clamp(16px,2.65vw,23px);font-weight:630;line-height:1.19;letter-spacing:-.032em;margin:5px 0 10px}
.bs-current {background:var(--accent-bg);color:var(--accent);border-radius:7px;padding:7px 9px;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px}
.bs-current[data-tone=decision],.bs-current[data-tone=maintainer] {color:var(--warn);background:var(--subtle)}
.bs-current[data-tone=attention] {color:var(--critical);background:var(--subtle)}
.bs-current strong {font-size:12px;flex:1 1 8em;font-weight:590}
.bs-current button,.bs .bs-task {font-size:11px;padding:1px 0;border:none;color:inherit;text-decoration:underline;text-underline-offset:3px;background:transparent}
.bs-facts {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(66px,100%),1fr));gap:7px 10px;margin:10px 0}
.bs-facts dt,.bs .bs-meta,.bs-empty,.bs-log time,.bs-coverage {color:var(--muted);font-size:11px}
.bs-facts dd {font-size:12px;margin:1px 0 0;font-weight:580}
.bs .bs-revision {font-size:11px;color:var(--muted);margin:0 0 7px}.bs-actions {margin:0;display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.bs-actions button {font-size:11px;border-radius:6px;padding:3px 7px}
.bs-actions .bs-primary {background:var(--fg);color:var(--bg);border-color:var(--fg)}
.bs-actions .bs-plain {background:transparent;border-color:transparent;color:var(--muted)}
.bs-actions .bs-plain:hover {background:var(--tint);color:var(--fg)}
.bs-disclosure {margin-top:10px;color:var(--muted);font-size:12px}
.bs-disclosure > summary {cursor:pointer;padding:3px 0}
.bs-section {border-top:1px solid var(--line);padding:9px 0 0;margin:9px 0 0}
.bs-section header {align-items:baseline;flex-wrap:wrap;gap:4px;margin-bottom:4px}
.bs-required header {display:flex;justify-content:space-between;gap:8px}
.bs-required header small {color:var(--muted);font-size:11px}
.bs-required ul {margin:4px 0}
.bs-required li {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1px 9px;padding:4px 0;font-size:12px}
.bs-required li strong {font-weight:560}
.bs-required li small {color:var(--muted);font-size:11px}
.bs-required li [data-tone=passed] {color:var(--accent)}
.bs-required li [data-tone=failed],.bs-required li [data-tone=cancelled] {color:var(--warn)}
.bs-required li .bs-step {grid-column:1/-1}
.bs-section p,.bs-log,.bs-checks {font-size:12px;margin:4px 0}
.bs-section ul {list-style:none;padding:0}
.bs-checks {max-height:13em;overflow-y:auto;scrollbar-width:thin}
.bs-checks li,.bs-log li {padding:3px 0;display:flex;align-items:baseline;gap:6px}
.bs-checks li span:first-child,.bs-log li span {flex:1}
.bs-checks small,.bs-log time {flex:none;font-size:10.5px;color:var(--muted)}
.bs-checks [data-tone=warn] {color:var(--warn)}
.bs .bs-check-filter {padding:2px 4px;background:transparent;font-size:11px}
.bs-stats {display:flex;flex-wrap:wrap;gap:3px 9px;font-size:11px;color:var(--muted)}
.bs-meter {display:flex;gap:2px;height:4px;margin:6px 0;border-radius:4px;overflow:hidden}
.bs-meter i {background:var(--line)}.bs-meter .passed{background:var(--accent)}.bs-meter .failed{background:var(--warn)}.bs-meter .pending{background:#7991a4}
.bs-empty {text-align:center;margin:20px 8px}
`

const pagerStyles = `
.bs .bs-pager {display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:8px;margin:0;padding:8px 12px}
.bs-pager button {min-width:32px;min-height:32px;padding:2px 6px;font-size:20px;line-height:1}
.bs-pager button:disabled {cursor:default}
.bs-pager div {display:grid;gap:1px;text-align:center;overflow-wrap:anywhere}
.bs-pager small {font-variant-numeric:tabular-nums}
`
const narrowSetup = `
  const [narrow,setNarrow]=React.useState(()=>typeof matchMedia==='function'&&matchMedia('(max-width: 480px)').matches);
  React.useEffect(()=>{
    const media=matchMedia('(max-width: 480px)');
    const update=()=>setNarrow(media.matches);
    media.addEventListener('change',update);
    update();
    return ()=>media.removeEventListener('change',update);
  },[]);`
const pager = `
   {narrow&&<nav className="bs-pager" aria-label="Watch navigation">
     <button type="button" aria-label="Previous watch" disabled={index<=0} onClick={()=>pick(list[index-1].id)}>‹</button>
     <div aria-live="polite" aria-atomic="true">{record&&<><b>{kind(record)} #{record.number}</b><span>{record.title}</span></>}<small>{index+1} of {list.length}</small></div>
     <button type="button" aria-label="Next watch" disabled={index<0||index>=list.length-1} onClick={()=>pick(list[index+1].id)}>›</button>
   </nav>}`

// Keep the exact previous shipped source for the version-fenced upgrade and rollback.
function view(withPager: boolean) {
  return `function View({records,preferences,savePreferences,selected,select,rowAction,preview}){${withPager ? narrowSetup : ''}
  const [query,setQuery]=React.useState('');
  const [picked,pick]=React.useState(selected || '');
  const [checkFilter,setCheckFilter]=React.useState('attention');
  const [busy,setBusy]=React.useState('');
  const [notice,setNotice]=React.useState(null);
  const modes=['Watching','Finished','All'];
  const mode=modes.includes(preferences.mode)?preferences.mode:'Watching';
  const repos=[...new Set(records.map(r=>r.repository).filter(Boolean))].sort();
  const repo=repos.includes(preferences.repo)?preferences.repo:'';
  const scoped=records.filter(r=>!repo||r.repository===repo);
  const done=r=>['MERGED','CLOSED'].includes(r.state);
  const active=r=>!done(r)&&r.watch==='watching';
  const comments=r=>r.kind==='issue'?r.comments:r.totalComments;
  const kind=r=>r.kind==='issue'?'Issue':'PR';
  const readable=v=>String(v||'').toLowerCase().replaceAll('_',' ');
  function age(at){
    const ms=typeof at==='number'?at:Date.parse(at);
    if(!Number.isFinite(ms))return '';
    const m=Math.max(0,Math.floor((Date.now()-ms)/60000));
    return !m?'just now':m<60?m+'m ago':m<1440?Math.floor(m/60)+'h ago':new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric'});
  }
  function nextTime(at){return new Date(at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}
  const groups=['Needs your decision','Needs attention','Needs a maintainer','In hand','Waiting','Monitoring','Inactive','Finished'];
  function group(r){
    if(done(r))return 'Finished';
    if(!active(r))return 'Inactive';
    if(r.care?.group==='decision')return 'Needs your decision';
    if(r.care?.group==='attention'||r.mergeable==='CONFLICTING'||(!r.care&&r.ci==='FAILURE'))return 'Needs attention';
    if(r.care?.group==='maintainer')return 'Needs a maintainer';
    if(r.mergePolicy?.sentinelApprovalUrl&&!r.mergePolicy.sentinelApprovalSent)return 'Needs attention';
    if(r.care?.group==='care')return 'In hand';
    if(r.error||r.care?.group==='paused'||['EXPECTED','PENDING','IN_PROGRESS'].includes(r.ci)||r.care?.waiting)return 'Waiting';
    return 'Monitoring';
  }
  function rowStatus(r){
    if(done(r)||!active(r))return readable(done(r)?r.state:r.watch);
    if(group(r)==='Needs your decision')return 'Decision needed';
    if(r.care?.group==='attention'||(!r.care&&r.ci==='FAILURE'))return 'Blocked';
    if(r.mergeable==='CONFLICTING')return 'Merge conflict';
    if(group(r)==='Needs attention')return 'Approval needed';
    if(r.error)return 'Retry scheduled';
    if(r.care?.group==='paused')return 'Pack paused';
    return group(r);
  }
  const watching=scoped.filter(active).length, finished=scoped.filter(done).length;
  const needle=query.trim().toLowerCase();
  const visible=scoped.filter(r=>(mode==='All'||(mode==='Watching'?active(r):done(r)))&&
    (!needle||[r.title,'#'+r.number,r.baseBranch,r.owner,r.repository,r.care?.summary,rowStatus(r)].some(x=>String(x||'').toLowerCase().includes(needle))));
  const list=groups.flatMap(g=>visible.filter(r=>group(r)===g).sort((a,b)=>(b.events?.[0]?.at||b.checked||0)-(a.events?.[0]?.at||a.checked||0)||b.number-a.number));
  ${withPager ? `const index=list.length?Math.max(0,list.findIndex(r=>r.id===picked)):-1;
  const record=list[index];` : 'const record=list.find(r=>r.id===picked)||list[0];'}
  const id=record?.id;
  const revision=record?.revision;
  React.useEffect(()=>{
    pick(id||'');
    if(!preview&&(id||selected))select(id||null).catch(e=>setNotice({id,text:e.message}));
  },[id,revision]);
  React.useEffect(()=>setCheckFilter('attention'),[id]);
  function change(patch){savePreferences({...preferences,...patch}).catch(e=>setNotice({text:e.message}))}
  async function act(r,action,task){
    if(busy||!rowAction)return;
    setBusy(action);setNotice(null);
    try {await rowAction(r.id,action,task)}
    catch(e){setNotice({id:r.id,text:e.message||'Try again.'})}
    finally{setBusy('')}
  }
  function button(r,action,label,style,task){
    return <button key={action} className={style} disabled={!rowAction||!!busy} aria-label={action==='Stop watching'?'Stop babysitting #'+r.number:undefined} onClick={()=>act(r,action,task)}>{busy===action?'Working…':label}</button>
  }
  function outcome(state){
    if(['ERROR','FAILURE','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE'].includes(state))return 'failed';
    if(state==='CANCELLED')return 'cancelled';
    if(['PENDING','IN_PROGRESS','QUEUED','WAITING','REQUESTED','EXPECTED','STALE'].includes(state))return 'pending';
    if(state==='SUCCESS')return 'passed';
    if(state==='SKIPPED'||state==='NEUTRAL')return 'skipped';
    return 'other';
  }
  function branchChecks(r){
    const policy=r.requiredChecks?.head===r.head&&r.requiredChecks?.base===r.baseBranch?r.requiredChecks:null;
    const entries=[...(policy?.checks||[]),...(policy?.workflows||[]).map(w=>({name:w.path.split('/').pop(),state:w.state,workflow:w.path}))];
    const met=entries.filter(c=>c.state==='SUCCESS'||(!c.workflow&&['SKIPPED','NEUTRAL'].includes(c.state))).length;
    return {policy,entries,met};
  }
  function refreshStatus(r){
    const checked=r.checked?'Checked '+age(r.checked):'No check recorded';
    if(!active(r)||r.care?.group==='paused')return checked;
    const next=r.pollState==='running'?'Refreshing now':r.pollState==='queued'?'Refresh queued':r.nextCheck?'Next '+nextTime(r.nextCheck):'';
    return [checked,next].filter(Boolean).join(' · ');
  }
  function cardFacts(r){
    const {policy,entries,met}=branchChecks(r);
    const activity=r.events?.[0];
    return <div className="bs-card-meta">
      {r.kind!=='issue'&&<><span>Required for {r.baseBranch||'merge'}: {!policy?.complete?'Unverified':entries.length?met+'/'+entries.length+' met':'None configured'}</span><span>Overall CI: {readable(r.ci)||'Not reported'}</span></>}
      <span>{refreshStatus(r)}</span>
      <span className="bs-card-activity">{activity?.detail?activity.detail+(age(activity.at)?' · '+age(activity.at):''):r.care?.summary||'No activity recorded'}</span>
    </div>;
  }
  function requiredChecks(r){
    const {policy,entries,met}=branchChecks(r);
    const waiting=r.watch==='watching'&&r.care&&!done(r);
    if(!policy&&!waiting)return null;
    const status=c=>({SUCCESS:'Passed',FAILURE:'Failed',EXPECTED:'Awaiting report',UNKNOWN:'Unverified',IN_PROGRESS:'Running'}[c.state]||readable(c.state));
    return <section className="bs-section bs-required" aria-label="Required checks"><header><h3>Required for {r.baseBranch||'merge'}</h3>
      {!!entries.length&&<small>{met}/{entries.length} CI checks met</small>}</header>
      {!!entries.length&&<ul>{entries.map((c,i)=><li key={i}><strong title={c.workflow||c.name}>{c.workflow?'Workflow · ':''}{c.name}</strong><small data-tone={outcome(c.state)}>{status(c)}</small>
        {c.failedSteps?.length>0&&<small className="bs-step">{c.failedSteps.join(' · ')}</small>}</li>)}</ul>}
      {!policy?<p className="bs-meta">Checking branch rules…</p>:!policy.complete?<p className="bs-meta">Full branch rules unverified</p>:!entries.length?<p className="bs-meta">No required CI checks configured</p>:null}
      {!!policy?.protections?.length&&<p className="bs-meta">Branch protections · {policy.protections.map(p=>p.name+(p.report?' ('+p.report+')':'')).join(' · ')}</p>}
    </section>
  }
  function checks(r){
    const runs=r.checks?.length?r.checks:(r.failed||[]).map(name=>({name,state:'FAILURE'}));
    const counts={};
    for(const run of runs){const key=outcome(run.state);counts[key]=(counts[key]||0)+1}
    const order=['failed','cancelled','pending','passed','skipped','other'].filter(k=>counts[k]);
    const unusual=run=>['failed','cancelled','pending'].includes(outcome(run.state));
    const hasAttention=runs.some(unusual);
    const filter=checkFilter==='attention'&&hasAttention?'attention':order.includes(checkFilter)?checkFilter:'all';
    const items=runs.filter(v=>filter==='all'||(filter==='attention'?unusual(v):outcome(v.state)===filter));
    return <section className="bs-section" aria-label="Checks"><header><h3>All checks</h3>{!!runs.length&&<select className="bs-check-filter" aria-label="Filter checks" value={filter} onChange={e=>setCheckFilter(e.target.value)}>
      {hasAttention&&<option value="attention">Follow-up</option>}<option value="all">All checks</option>{order.map(k=><option key={k} value={k}>{k[0].toUpperCase()+k.slice(1)}</option>)}</select>}</header>
      {runs.length>0?<><div className="bs-meter" aria-hidden="true">{order.map(k=><i key={k} className={k} style={{flexGrow:counts[k]}}/>)}</div><div className="bs-stats">{order.map(k=><span key={k}>{counts[k]} {k}</span>)}</div>
      <ul className="bs-checks">{items.map((v,i)=><li key={i}><span>{v.name}</span><small data-tone={outcome(v.state)==='failed'?'warn':''}>{readable(v.state)}</small></li>)}</ul></>:<p className="bs-meta">{r.ci?'CI '+readable(r.ci):'No check results reported'}</p>}
      {r.coverage&&/incomplete|partial|unknown/i.test(r.coverage)&&<span className="bs-coverage">{r.coverage}</span>}
    </section>
  }
  function navigate(event){
    const buttons=Array.from(event.currentTarget.querySelectorAll('.bs-pick'));
    const index=buttons.indexOf(event.target);
    if(index<0)return;
    const next={ArrowDown:Math.min(index+1,buttons.length-1),ArrowUp:Math.max(index-1,0),Home:0,End:buttons.length-1}[event.key];
    if(next==null)return;
    event.preventDefault();
    buttons[next].focus();pick(list[next].id);
  }
  function inspector(r){
    const isPR=r.kind!=='issue', allowed=r.actions||[];
    const status=done(r)?readable(r.state):r.watch!=='watching'?readable(r.watch):(r.care?.group==='decision'||r.care?.group==='attention'?r.care.summary:null)||(r.mergeable==='CONFLICTING'?'Merge conflict · reconcile the branch on GitHub':null)||r.care?.summary||(!r.care&&r.ci==='FAILURE'?'CI failed · open GitHub to inspect the failing checks':null)||(r.error?(r.error+' Retrying '+new Date(r.nextCheck).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+' · showing last known status'):null)||(isPR?'Watching this pull request':'Watching this issue');
    const feedback=[['Inline reply',r.latestInline],['Review',r.latestReview],['Comment',r.latestComment]].filter(x=>x[1]).sort((a,b)=>String(b[1].at).localeCompare(String(a[1].at)));
    const facts=[['Watcher',r.owner],...(isPR?[['Target',r.baseBranch]]:[]),['Comments',comments(r)],...(isPR?[['Open threads',r.threads]]:[])];
    const actions=[['Open inline','Details','bs-primary'],['Open source','GitHub ↗',''],['Discuss','Discuss',''],['Handoff','Handoff',''],['Pause','Pause','bs-plain'],['Resume','Resume',''],['Stop watching','Stop','bs-plain'],['Unsubscribe','Unsubscribe','bs-plain']];
    const tools={'github.issues':'PR status','github.repository':'Repository lookup','github.pull_request':'PR branch operation','github.issue_update':'Review conversation','github.watch':'Babysitter report'};
    const history=[...(r.workActivity||[]).map(v=>({at:v.at,detail:tools[v.tool]+' · '+(v.outcome==='ok'?'done':readable(v.outcome))})),...(r.events||[])].sort((a,b)=>b.at-a.at).slice(0,6);
    return <section key={r.id} className="bs-inspector" aria-label="Selected watch">
      <div className="bs-identity"><b>{kind(r)} #{r.number}</b><span>{r.repository}</span><span>{r.draft?'draft':readable(r.state)}</span></div>
      <h1>{r.title}</h1>
      <div className="bs-current" data-tone={r.care?.group}><strong>{status}</strong>{r.mergePolicy?.sentinelApprovalUrl && !r.mergePolicy.sentinelApprovalSent && r.care?.group!=='decision'
        ? button(r,'Review Sentinel run','Review run') : r.care?.task&&button(r,'View task',r.care.group==='decision'?'Answer decision':'View work',null,r.care.task)}</div>
      <dl className="bs-facts">{facts.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value??'Unknown'}</dd></div>)}</dl>
      {(r.author?.login||r.head)&&<p className="bs-revision">{[r.author?.login&&'@'+r.author.login,r.head&&r.head.slice(0,7),r.mergeable==='CONFLICTING'&&'Merge conflict'].filter(Boolean).join(' · ')}</p>}
      <nav className="bs-actions" aria-label="Watch actions">{allowed.includes('Start babysitting')&&button(r,'Start babysitting','Start babysitting','bs-primary')}{actions.filter(([a])=>a==='Open inline'||allowed.includes(a)).map(([a,label,style])=>button(r,a,label,style))}</nav>
      {isPR&&<details className="bs-disclosure"><summary>CI checks</summary>{requiredChecks(r)}{checks(r)}</details>}
      {(isPR||feedback.length>0||r.feedback)&&<details className="bs-disclosure"><summary>{isPR?'Review & comments':'Comments'}</summary><section className="bs-section" aria-label="Review and comments"><header>{allowed.includes('View feedback')&&button(r,'View feedback','Open feedback ↗','bs-task')}</header>
        {r.review&&<p>{readable(r.review)}</p>}{r.feedback?.detail&&<p>{r.feedback.detail} {!r.care&&allowed.includes('Mark seen')&&button(r,'Mark seen','Mark seen','bs-task')}</p>}
        {feedback.length>0?<ul className="bs-log">{feedback.map(([label,n])=><li key={label}><span>{label}{n.by?' · @'+n.by:''}</span><time>{age(n.at)}</time></li>)}</ul>:!r.feedback&&!r.review&&<p className="bs-meta">No recent feedback recorded</p>}
      </section></details>}
      <details className="bs-disclosure"><summary>Activity & history</summary><section className="bs-section" aria-label="Watch activity">
       {(r.careNote&&r.careNote!==status)&&<p>{r.careNote}</p>}
       {(r.tasks||[]).filter(j=>!r.care||['queued','running'].includes(j.state)||r.care.task===j.task).slice(0,4).map(j=><p key={j.task}><button className="bs-task" disabled={!rowAction||!!busy} onClick={()=>act(r,'View task',j.task)}>{j.action} · {readable(j.state)}</button></p>)}
       {history.length>0&&<ul className="bs-log">{history.map((v,i)=><li key={i}><span>{v.detail}</span><time>{age(v.at)}</time></li>)}</ul>}
       <p className="bs-meta">{refreshStatus(r)}</p>
      </section></details>
    </section>
  }
  return <main className="bs"><style>{${JSON.stringify(withPager ? styles + pagerStyles : styles)}}</style>
   <section className="bs-summary" aria-label="Watch summary"><b>{watching} {watching===1?'active watch':'active watches'}</b>{record?.checked>0&&<time>#{record.number} · checked {age(record.checked)}</time>}</section>
   <div className="bs-toolbar"><nav aria-label="Watch status">{modes.map(m=><button key={m} aria-pressed={mode===m} onClick={()=>change({mode:m})}>{m}{m==='Finished'&&<small>{finished}</small>}</button>)}</nav>
   <input type="search" aria-label="Find a watch" placeholder="Find a watch…" value={query} onChange={e=>setQuery(e.target.value)}/>
   {repos.length>1&&<select aria-label="Repository" value={repo} onChange={e=>change({repo:e.target.value})}><option value="">All repositories</option>{repos.map(v=><option key={v}>{v}</option>)}</select>}</div>
   {notice&&(!notice.id||notice.id===id)&&<p role="alert">{notice.text}</p>}
   ${withPager ? `${pager.trimStart()}
   ` : ''}{record?${withPager ? 'narrow?inspector(record):' : ''}<aside className="bs-rail" aria-label="Watch list" onKeyDown={navigate}>{groups.map(g=>{
     const rows=list.filter(r=>group(r)===g);
     return rows.length>0&&<section key={g}><h3><i className="bs-dot" data-tone={g==='Needs attention'?'critical':g==='In hand'?'active':'quiet'}/>{g}<small>{rows.length}</small></h3>
      {rows.map(r=><article key={r.id} className="bs-card"><button className="bs-pick" tabIndex={r.id===id?0:-1} aria-pressed={r.id===id} onClick={()=>pick(r.id)}><span className="bs-ref">{kind(r)} #{r.number}</span><b>{r.title}</b><small>{rowStatus(r)}</small></button>{cardFacts(r)}{r.id===id&&inspector(r)}</article>)}
     </section>})}</aside>:<p className="bs-empty">{query?'No matching watches.':mode==='Finished'?'No finished watches.':mode==='Watching'?'No active watches in this view.':'No watches yet.'}</p>}
  </main>
}`
}

export const groupedBabysittingView = view(false)
export const babysittingView = view(true)
