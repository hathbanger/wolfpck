// Editable source for the Issue Queue starter. The frame provides React and the scoped app SDK.
export const queueView = String.raw`
 const [query, setQuery] = React.useState('');
 const [expanded, setExpanded] = React.useState(null);
 const source = preferences.source || 'All sources';
 const priority = preferences.priority || 'all';
 const sources = ['All sources', 'GitHub', 'Sentry'];
 const counts = Object.fromEntries(sources.map(s => [s, s === 'All sources' ? records.length : records.filter(r => r.source === s).length]));
 const reports = records.map(r => ({...r, info: r.presentation || {key:r.id, signal:r.title, subject:r.title, reference:r.label, summary:r.detail}}));
 const scope = reports.filter(r => source === 'All sources' || r.source === source);
 const needsPerson = scope.filter(r => r.info.needsPerson).length;
 const assessed = scope.some(r => r.info.level != null || r.info.needsPerson);
 const headline = assessed ? 'Needs a person' : 'Unrated reports';
 const headlineCount = assessed ? needsPerson : scope.length;
 const headlineFilter = assessed ? 'person' : 'unrated';
 const bandOf = r => r.info.level == null ? 'unrated' : String(r.info.level);
 const bands = Array.from(new Set(scope.map(bandOf))).sort((a,b) => a === 'unrated' ? 1 : b === 'unrated' ? -1 : Number(b)-Number(a)).map(key => ({
   key, label:key === 'unrated' ? 'Unrated' : 'Level '+key, count:scope.filter(r => bandOf(r) === key).length
 }));
 const needle = query.trim().toLowerCase();
 const groups = new Map();
 for (const r of scope) {
   if (priority !== 'all' && (priority === 'person' ? !r.info.needsPerson : bandOf(r) !== priority)) continue;
   if (needle && ![r.title, r.label, r.source, r.info.signal, r.info.project, r.info.environment, r.info.sentryId].some(x => String(x || '').toLowerCase().includes(needle))) continue;
   const key = r.info.key;
   if (!groups.has(key)) groups.set(key, {key, members:[], rank:-1, affected:-1});
   const group = groups.get(key);
   group.members.push(r);
   group.rank = Math.max(group.rank, r.info.level ?? -1);
   group.affected = Math.max(group.affected, r.info.affected ?? -1);
 }
 const sorted = [...groups.values()].sort((a,b) => b.rank-a.rank || b.affected-a.affected || b.members.length-a.members.length);
 const {rows,pager} = pageOf(sorted, JSON.stringify([source,priority,needle]));
 function switchSource(s) {
   setExpanded(null);
   return changeList({source:s, priority:'all', pageIndex:0, pageFilter:''});
 }
 function switchPriority(key) {
   setExpanded(null);
   return filterBy('priority', priority === key ? 'all' : key);
 }
 function search(value) {
   setQuery(value);
   setExpanded(null);
   if (selected) pick(null);
 }
 function toggle(group) {
   if (group.members.length === 1) return pick(selected === group.members[0].id ? null : group.members[0].id);
   if (selected) pick(null);
   setExpanded(expanded === group.key || group.members.some(r => r.id === selected) ? null : group.key);
 }
 function detail(r) {
   const i = r.info;
   return <section className="q-evidence" aria-label="Report evidence">
     <h3>{i.needsPerson ? 'Why this needs a person' : 'Evidence'}</h3>
     <p>{i.summary || i.reason || (i.subject !== i.signal ? i.subject : 'Open the source for the full report.')}</p>
     <small>{[r.source+' '+(i.reference || ''), i.environment, i.sourceState || r.state?.toLowerCase(), i.lastSeen && 'Last seen '+new Date(i.lastSeen).toLocaleString()].filter(Boolean).join(' · ')}</small>
     {(r.links || []).map(link => <small key={link.id}>{link.kind} link · {link.title}</small>)}
   </section>;
 }
 const glyph = (name) => <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{name==='search' ? <><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></> : name==='signal' ? <><path d="M2 11h4l2.5-7L12 16l2.5-6H18"/></> : <path d="m7 5 5 5-5 5"/>}</svg>;
 return <main className="triage-queue"><h1 className="q-sr">Issue Queue</h1>
   <nav className="q-sources" aria-label="Issue sources">{sources.map(s => <button key={s} aria-label={s} aria-pressed={s===source} onClick={()=>switchSource(s)}>{s==='All sources'?'All sources':s}<span>{counts[s]}</span></button>)}</nav>
   {scope.length > 0 && <section className="q-overview" aria-label="Review overview">
     <button className="q-headline" aria-label={headline+': '+headlineCount+' reports'} aria-pressed={priority===headlineFilter} onClick={()=>switchPriority(headlineFilter)}>
       <span className="q-number">{headlineCount}</span>
       <span className="q-headline-copy"><strong>{headline}</strong><small>{assessed?'of '+scope.length+' loaded reports':'No triage level reported'}</small></span>
       <span className="q-wave">{glyph('signal')}</span>
     </button>
     <div className="q-meter" aria-hidden="true">{bands.map(b=><i key={b.key} data-band={b.key} style={{flexGrow:b.count}}/>)}</div>
     <div className="q-legend" aria-label="Filter by reported triage level">{bands.map(b=><button key={b.key} aria-pressed={priority===b.key} onClick={()=>switchPriority(b.key)} title={'Filter '+b.label.toLowerCase()+' reports'}><i data-band={b.key}/>{b.label}<b>{b.count}</b></button>)}</div>
   </section>}
   <div className="q-status">{alerts}</div>
   <header className="q-list-heading"><h2 title="Sorted by highest reported level, then people affected, then report count">Issue groups <span>{sorted.length}</span></h2>
     <label className="q-search">{glyph('search')}<input type="search" aria-label="Search reports" placeholder="Search reports" value={query} onChange={e=>search(e.target.value)}/></label>
   </header>
   {priority!=='all'&&<button className="q-reset" onClick={()=>switchPriority(priority)}>{priority==='person'?'Needs a person':priority==='unrated'?'Unrated':'Level '+priority}<span aria-hidden="true"> ×</span></button>}
   {sorted.length===0 && <div className="q-empty"><strong>{records.length===0?'No reports loaded':scope.length===0?'No '+source+' reports':'No matching reports'}</strong>
     <p>{records.length===0?'Refresh the sources to load this queue.':scope.length===0?'Try another source or refresh the queue.':'Try another search or clear your filters.'}</p>
     {scope.length>0 && <button onClick={()=>{search('');filterBy('priority','all')}}>Clear filters</button>}</div>}
   {rows.map(group=>{
     const first = group.members[0], info = first.info, multi = group.members.length>1;
     const chosen = group.members.find(r=>r.id===selected), open = multi ? expanded===group.key || !!chosen : !!chosen;
     const environments = [...new Set(group.members.map(r=>r.info.environment).filter(Boolean))];
     const meta = multi ? [info.project, ...environments] : [info.project || first.source, info.environment, info.reference];
     return <article key={group.key} className="q-group" data-open={open}>
       <button className="row q-row" aria-expanded={open} title={group.rank>=0?'Highest reported level: '+group.rank:'No reported triage level'} onClick={()=>toggle(group)}>
         <i className="q-marker" data-band={group.rank}/><span className="q-sr">{group.rank>=0?'Level '+group.rank:'Unrated'}</span><span className="q-row-title"><strong title={info.subject}>{info.signal}</strong><small>{meta.filter(Boolean).join(' · ')}</small></span>
         {(group.affected>=0 || multi) && <span className="q-stat">
           {group.affected>=0 && <b title="Highest count of people affected in a single report">{group.affected} affected</b>}
           {multi && <span className="q-group-count">{group.members.length}<span> reports</span></span>}
         </span>}
         <span className="q-chevron">{glyph('chevron')}</span>
       </button>
       {open && multi && <div className="q-members">{group.members.map(r=><div key={r.id}>
         <button className="q-member" aria-pressed={selected===r.id} onClick={()=>pick(selected===r.id?null:r.id)}>
           <b>{r.source} {r.info.reference}</b><span>{r.info.subject}</span>
         </button>{r.id===selected && detail(r)}</div>)}</div>}
       {open && !multi && detail(first)}
     </article>;
   })}{pager}</main>
}`
