// Agent-authored copies carry their layout with the version, including in older open windows.
const styles = `
.watchdesk {--ink:var(--fg);--dim:var(--muted);--line2:var(--line);--conflict:#9f4139;--ci:#925c17;--calm:#45766a;--quiet:#757779;--purple:#825694;max-width:920px;padding:10px 12px 16px;color:var(--ink);font-family:system-ui,sans-serif}
[data-theme=dark] .watchdesk {--conflict:#ef968a;--ci:#e3b16b;--calm:#8bc2ac;--quiet:#a7aaae;--purple:#c5a0d5}
.watchdesk * {min-width:0}
.watchdesk button {font:inherit;color:inherit}
.watchdesk .wd-overview {display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;padding:0 2px 8px;color:var(--dim);font-size:11px}
.wd-overview strong {font-size:13px;color:var(--ink);font-weight:620}
.wd-overview time {margin-left:auto;font-variant-numeric:tabular-nums}
.wd-label::before {content:"";width:6px;height:6px;border-radius:50%;background:var(--tone);flex:none}
.watchdesk .wd-controls {display:flex;align-items:center;justify-content:space-between;gap:6px;margin:0 0 5px;flex-wrap:wrap}
.wd-controls nav {margin:0;gap:2px}
.watchdesk .wd-controls button {border:0;background:none;border-radius:6px;font-size:12px;padding:5px 8px;color:var(--dim)}
.watchdesk .wd-controls button[aria-pressed=true] {background:var(--tint);color:var(--ink)}
.wd-controls button span {margin-left:4px;font-variant-numeric:tabular-nums}
.watchdesk .wd-controls input {width:9em;flex:0 1 9em;max-width:100%;font-size:12px;padding:4px 7px;background:transparent}
.wd-controls select {font-size:12px;max-width:100%}
.wd-label {display:flex;align-items:center;gap:6px;margin:7px 0 2px;font-size:12px;font-weight:620;color:var(--tone)}
.wd-label small {font-size:10px;color:var(--dim);font-weight:500}
.watchdesk .wd-row {border:0;background:none;border-bottom:1px solid var(--line2);border-radius:0;padding:0;margin:0}
.watchdesk .wd-pick {display:block;text-align:left;border:0;border-radius:7px;background:transparent;padding:8px 6px;width:100%;line-height:1.32}
.watchdesk .wd-pick:hover,.watchdesk .wd-pick[aria-expanded=true] {background:var(--tint)}
.wd-pick strong {display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}
.wd-pick strong {-webkit-line-clamp:2;font-size:13px;font-weight:600;letter-spacing:-.018em}
.wd-detail {padding:2px 7px 11px;font-size:12px}
.wd-detail p {font-size:12px;line-height:1.45;margin:4px 0}
.wd-detail b {font-weight:600}
.wd-detail ul {margin:4px 0 7px;padding-left:17px}
.watchdesk .wd-row {padding:5px 0}.wd-statusline {display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:0 6px 3px}.wd-statusline span{font-size:11.5px;color:var(--calm);flex:1 1 130px}.wd-statusline[data-group=attention] span{color:var(--conflict)}.watchdesk .wd-statusline button {background:none;border:0;padding:2px;font-size:11px;color:var(--dim)}.watchdesk .wd-statusline button:hover{text-decoration:underline;color:var(--ink)}
.watchdesk .wd-pick {padding:4px 6px}
.wd-facts,.wd-actions {display:flex;gap:4px 6px;align-items:center;flex-wrap:wrap}
.wd-facts {font-size:11px;color:var(--dim);margin-top:4px}
.wd-facts code {color:var(--ink);font:500 10.5px ui-monospace,monospace;overflow-wrap:anywhere}
.wd-facts span+span::before {content:'·';margin-right:5px}
.wd-context {display:block;color:var(--dim);font-size:11px;margin-top:3px}
.wd-actions {padding:3px 6px 2px}
.watchdesk .wd-actions button,.watchdesk .wd-progress button {font-size:11px;line-height:1.4;border:1px solid var(--line2);border-radius:6px;padding:3px 7px;background:var(--card);color:var(--ink)}
.watchdesk .wd-actions button:first-child {background:var(--tint);font-weight:600}
.watchdesk .wd-actions button:hover,.watchdesk .wd-progress button:hover {border-color:var(--muted)}
.wd-progress {font-size:11px;color:var(--dim);margin:3px 6px;display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.wd-progress[role=alert]{color:var(--conflict)}
.wd-activity {color:var(--dim);font-size:11px}
.wd-empty {color:var(--dim);margin:24px 0;text-align:center}
.watchdesk .pager {justify-content:center;align-items:center;margin:14px 0 0}
@media(max-width:340px){.watchdesk{padding:10px}.watchdesk .wd-controls input{width:7em;flex-basis:7em}}
`

export const watchDeskView = `function View({records,status,preferences,savePreferences,select,selected,rowAction,preview}){
 const [query,setQuery]=React.useState('');
 const [error,setError]=React.useState('');
 const [page,setPage]=React.useState(0);
 const [pending,setPending]=React.useState('');
 const [receipt,setReceipt]=React.useState(null);
 async function act(r,action,task){
   if(pending||!rowAction)return;
   setPending(r.id);setReceipt({id:r.id,text:action+'…'});
   try {const text=await rowAction(r.id,action,task);setReceipt({id:r.id,text});}
   catch(e){setReceipt({id:r.id,text:e.message||'Try again.',error:true});}
   finally{setPending('');}
 }
 function rowButtons(r){
   const allowed=r.actions||(preview?[r.threads>0?'Resolve threads':hasFeedback(r)?'Address feedback':'',failedCI(r)?'Fix failing checks':'']:[]), work=[];
   if(allowed.includes('Start babysitting'))work.push('Start babysitting');
   else if(allowed.includes('Resolve threads'))work.push('Resolve threads');
   else if(allowed.includes('Address feedback')&&!finished(r))work.push('Address feedback');
   if(!allowed.includes('Start babysitting')&&allowed.includes('Fix failing checks'))work.push('Fix failing checks');
   if(!work.length)work.push('Discuss');
   const running=(r.tasks||[]).filter(j=>['queued','running'].includes(j.state));
   return <div className="wd-actions">{work.map(a=>{
     const job=running.find(j=>j.action===a);
     return <button key={a} disabled={!rowAction||!!pending} onClick={()=>act(r,job?'View task':a,job?.task)}>{job?a+' · '+job.state:a}</button>
   })}<button disabled={!rowAction||!!pending} onClick={()=>act(r,'Open inline')}>Details ›</button></div>;
 }
 const run=fn=>Promise.resolve().then(fn).catch(e=>setError(e.message));
 const modes=['Watching','Finished','All'];
 const mode=modes.includes(preferences.mode)?preferences.mode:'Watching';
 const repo=preferences.repo||'All repositories';
 const finished=r=>['MERGED','CLOSED'].includes(r.state);
 const active=r=>r.watch==='watching'&&!finished(r);
 const repos=[...new Set(records.map(r=>r.repository).filter(Boolean))].sort();
 const scoped=records.filter(r=>repo==='All repositories'||!repos.includes(repo)||r.repository===repo);
 const groups=[
   {id:'attention',name:'Critical incident',tone:'conflict'},
   {id:'decision',name:'Needs your decision',tone:'ci'},
   {id:'maintainer',name:'Needs a maintainer',tone:'ci'},
   {id:'care',name:'In hand',tone:'calm'},
   {id:'following',name:'Monitoring',tone:'quiet'},
   {id:'review',name:'Feedback to check',tone:'purple'},
   {id:'conflict',name:'Merge conflicts',tone:'conflict'},
   {id:'checks',name:'Failing checks',tone:'ci'},
   {id:'connection',name:'Watch errors',tone:'conflict'},
   {id:'waiting',name:'In progress',tone:'quiet'},
   {id:'ready',name:'Passing checks',tone:'calm'},
   {id:'paused',name:'Inactive watches',tone:'quiet'},
   {id:'finished',name:'Finished',tone:'quiet'}
 ];
 const failedCI=r=>['FAILURE','ERROR','CANCELLED','TIMED_OUT','ACTION_REQUIRED'].includes(r.ci);
 const hasFeedback=r=>!!r.feedback||r.review==='CHANGES_REQUESTED'||r.threads>0;
 function group(r){
   if(finished(r))return 'finished';
   if(!active(r))return 'paused';
   if(r.care)return r.care.group;
   if(r.error)return 'connection';
   if(hasFeedback(r))return 'review';
   if(r.mergeable==='CONFLICTING')return 'conflict';
   if(failedCI(r))return 'checks';
   if(r.ci==='SUCCESS'&&!r.draft)return 'ready';
   return 'waiting';
 }
 function evidence(r){
   const failed=r.failed||[], g=group(r);
   if(r.care&&active(r))return r.care.summary;
   if(g==='conflict')return 'Reconcile the branch with its base';
   if(g==='connection')return r.error;
   if(g==='checks')return failed.length ? failed.length+' failed '+(failed.length===1?'check':'checks') : 'CI needs attention';
   if(g==='review'){
     const signals=[r.review==='CHANGES_REQUESTED'?'Changes requested':'',r.threads>0?r.threads+' unresolved '+(r.threads===1?'thread':'threads'):''];
     const other=(r.feedback?.detail||'').split(' · ').filter(x=>x.toLowerCase()!=='changes requested'&&!/^[0-9]+ unresolved review threads?$/.test(x));
     return [...signals,...other].filter(Boolean).join(' · ');
   }
   if(g==='finished')return r.state==='MERGED'?'Merged':'Closed';
   if(g==='paused')return r.watch;
   if(r.kind==='issue')return 'Open issue';
   if(r.draft)return 'Draft pull request';
   if(r.review==='REVIEW_REQUIRED')return 'Awaiting review';
   if(g==='ready')return r.review==='APPROVED'?'Review approved':'CI passed';
   return r.ci==='PENDING'||r.ci==='EXPECTED'?'Checks in progress':'Awaiting a check result';
 }
 const latest=r=>(r.events||[])[0];
 function age(ms){
   if(!ms)return '';
   const minutes=Math.max(0,Math.floor((Date.now()-ms)/60000));
   if(!minutes)return 'just now';
   if(minutes<60)return minutes+'m ago';
   if(minutes<1440)return Math.floor(minutes/60)+'h ago';
   return Math.floor(minutes/1440)+'d ago';
 }
 const watching=scoped.filter(active);
 const lastChecked=watching.reduce((time,r)=>Math.max(time,r.checked||0),0);

 const inHand=watching.filter(r=>r.care?.group==='care').length;
 const critical=watching.filter(r=>r.care?.group==='attention').length;
 const done=scoped.filter(finished).length;
 function change(patch){
   setPage(0);
   run(async()=>{if(selected)await select(null);await savePreferences({...preferences,...patch})});
 }
 const needle=query.trim().toLowerCase();
 const list=scoped.filter(r=>(mode==='All'||(mode==='Watching'?active(r):finished(r)))&&(!needle||[r.title,'#'+r.number,r.owner,r.repository,r.baseBranch,evidence(r)].some(v=>String(v||'').toLowerCase().includes(needle))));
 const sorted=groups.flatMap(g=>list.filter(r=>group(r)===g.id).sort((a,b)=>(latest(b)?.at||b.checked||0)-(latest(a)?.at||a.checked||0)||b.number-a.number));
 const size=8,last=Math.max(0,Math.ceil(sorted.length/size)-1),index=Math.min(last,page);
 const shown=sorted.slice(index*size,(index+1)*size);
 return <main className="watchdesk" aria-label="Watch list"><style>{${JSON.stringify(styles)}}</style>
 <section className="wd-overview" aria-label="Watch summary"><strong>{watching.length} {watching.length===1?'active watch':'active watches'}</strong>{inHand>0&&<span>{inHand} in progress</span>}{critical>0&&<span>{critical} critical</span>}{lastChecked>0&&<time title={new Date(lastChecked).toLocaleString()}>Checked {age(lastChecked)}</time>}</section>
 <div className="wd-controls"><nav aria-label="Watch status">{modes.map(m=><button key={m} aria-pressed={m===mode} onClick={()=>change({mode:m,band:''})}>{m}{m==='Finished'&&<span>{done}</span>}</button>)}</nav>
 <input type="search" aria-label="Find a watch" placeholder="Find…" value={query} onChange={e=>{setPage(0);setQuery(e.target.value)}}/>
 {repos.length>1&&<select aria-label="Repository" value={repos.includes(repo)?repo:'All repositories'} onChange={e=>change({repo:e.target.value,band:''})}>{['All repositories',...repos].map(x=><option key={x}>{x}</option>)}</select>}</div>
 {error&&<p role="alert">{error}</p>}
 {groups.map(g=>{
   const rows=shown.filter(r=>group(r)===g.id);
   if(!rows.length)return null;
   return <section key={g.id} aria-label={g.name}><h2 className="wd-label" style={{'--tone':'var(--'+g.tone+')'}}>{g.name} <small>{list.filter(r=>group(r)===g.id).length}</small></h2>
   {rows.map(r=>{
     const comments=r.kind==='issue'?r.comments:r.totalComments;
     const lastJob=!r.care&&(r.tasks?.find(j=>['queued','running'].includes(j.state))||r.tasks?.[0]);
     return <article key={r.id} className="wd-row"><button className="wd-pick" aria-expanded={selected===r.id} onClick={()=>run(()=>select(selected===r.id?null:r.id))}>
       <strong>{r.title}</strong>
       <span className="wd-facts"><span>{r.kind==='issue'?'Issue':'PR'} #{r.number}</span>
       {r.kind!=='issue'&&<span>{r.baseBranch?<>Into <code>{r.baseBranch}</code></>:'Target unavailable'}</span>}
       <span>{comments!=null?comments+' '+(comments===1?'comment':'comments'):'Comment count unavailable'}</span>{r.owner&&<span>{r.owner}</span>}{repos.length>1&&<span>{r.repository}</span>}</span>
       {!r.care&&<span className="wd-context">{[evidence(r),active(r)&&g.id!=='conflict'&&r.mergeable==='CONFLICTING'?'Merge conflict':''].filter(Boolean).join(' · ')}</span>}
     </button>{r.care?<div className="wd-statusline" data-group={r.care.group}><span>{active(r)?r.care.summary:finished(r)?(r.state==='MERGED'?'Merged':'Closed'):r.watch}</span>{r.care.task&&<button disabled={!!pending||!rowAction} onClick={()=>act(r,'View task',r.care.task)}>View work</button>}<button disabled={!!pending||!rowAction} onClick={()=>act(r,'Open inline')}>Details ›</button>{r.actions?.includes('Stop watching')&&<button aria-label={'Stop babysitting #'+r.number} disabled={!!pending} onClick={()=>act(r,'Stop watching')}>Stop</button>}</div>:rowButtons(r)}
     {receipt?.id===r.id&&(pending===r.id||!lastJob||receipt.text!==lastJob.action+' · '+lastJob.state)&&<p className="wd-progress" role={receipt.error?'alert':'status'}>{receipt.text}</p>}
     {lastJob&&<div className="wd-progress"><span>{lastJob.name} · {lastJob.action} · {lastJob.state.replaceAll('_',' ')}</span><button disabled={!!pending} onClick={()=>act(r,'View task',lastJob.task)}>View task</button></div>}
     {selected===r.id&&<div className="wd-detail">
       {!r.care&&r.feedback&&<p><b>Unread feedback</b> · {r.feedback.detail}</p>}
       <details className="wd-activity"><summary>Watch activity</summary>
         <p>{r.repository}{r.kind==='pull_request'&&r.threads!=null?' · '+r.threads+' open review '+(r.threads===1?'thread':'threads'):''}{r.ci?' · CI '+r.ci.toLowerCase():''}</p>
         {r.care&&r.feedback&&<p>{r.feedback.detail}</p>}{r.careNote&&<p>{r.careNote}</p>}
         {latest(r)?.detail&&latest(r)?.detail!==r.feedback?.detail&&<p>{latest(r).detail}</p>}
         {!!r.failed?.length&&<details><summary>Failed checks · {r.failed.length}</summary><ul>{r.failed.map((name,i)=><li key={i}>{name}</li>)}</ul></details>}
         {r.checked&&<p>Checked {age(r.checked)}{r.nextCheck&&active(r)?' · next '+new Date(r.nextCheck).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''}</p>}
       </details>
       <div className="wd-actions">{['View feedback','Mark seen','Stop watching','Unsubscribe'].filter(a=>(r.actions||[]).includes(a)&&(!r.care||!['Mark seen','Stop watching'].includes(a))).map(a=><button key={a} disabled={!!pending} onClick={()=>act(r,a)}>{a}</button>)}<details><summary>More actions</summary><div className="wd-actions">{(r.actions||[]).filter(a=>['Discuss','Investigate','Handoff','Pause','Resume','Open source'].includes(a)).map(a=><button key={a} disabled={!!pending} onClick={()=>act(r,a)}>{a}</button>)}</div></details></div>
     </div>}</article>})}</section>
 })}
 {!sorted.length&&<p className="wd-empty">{query?'No matching watches.':mode==='Finished'?'No finished watches.':mode==='Watching'?'No active watches in this view.':'No watches yet.'}</p>}
 {last>0&&<nav className="pager" aria-label="Result pages"><button aria-label="Previous page" disabled={!index} onClick={()=>setPage(index-1)}>‹</button><span>{index*size+1}–{Math.min((index+1)*size,sorted.length)} of {sorted.length}</span><button aria-label="Next page" disabled={index===last} onClick={()=>setPage(index+1)}>›</button></nav>}
 </main>
}`
