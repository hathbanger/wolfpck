import { ownerInput, setOwnerInput } from './owner-inputs'
import { displayTime } from './display-time'
import { FirstAssignment } from './FirstAssignment';
import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  FolderSearch,
  GitBranch,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { api, type Row } from "./cards";
import { Face } from "./Chrome";
import { ModelPicker, type ModelSelection } from "./ModelPicker";
import { Button } from "./Button";
import type { TeamView as View } from "../runtime/team-audit";
import "./team.css";

const problem = (e: unknown) =>
  String(e instanceof Error ? e.message : e);
export function RecommendedTeam({
  pack,
  homebase,
  agents,
  edit,
  chat,
  graph, design, lastModel,
}: {
  pack: string;
  homebase: string;
  agents: Row[];
  edit: () => void;
  chat: (thread: string) => void;
  graph: () => void; design:()=>void; lastModel?:ModelSelection | null;
}) {
  const [view, V] = useState<View>(),
    [revision, refresh] = useState(0),
    [err, E] = useState(""),
    [pending, B] = useState(false),
    [selected, S] = useState<Record<string, boolean>>({}),
    [names, N] = useState<Record<string, string>>({}),
    [picker, P] = useState(false),
    [added, A] = useState<{ threads: string[] }>();
  const [resetting,reset]=useState(false), [archive,setArchive]=useState(false);
  const [startAssignments, setStartAssignments] = useState(true);
  const [binding, M] = useState<ModelSelection>(() =>
    lastModel ?? { provider: "codex-account", model: "gpt-6.2-astra" },
  );
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    let entering = true;
    async function load() {
      try {
        const data: View = await api.command(
          entering ? "enterTeam" : "teamReview",
          { pack },
        );
        entering = false;
        if (!active) return;
        V(data);
        E("");
        if (
          ["queued", "running", "indexed", "interviewing", "planning"].includes(
            data.state,
          )
        )
          timer = setTimeout(load, 650);
      } catch (e) {
        if (active) E(problem(e));
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pack, revision]);
  async function rescan() {
    B(true);
    E("");
    try {
      V(await api.command("refreshTeam", { pack }));
      S({});
      N({});
      A(undefined);
      refresh((r) => r + 1);
    } catch (e) {
      E(problem(e));
    } finally {
      B(false);
    }
  }
  const report = view?.report;
  const recruited = new Map(view?.recruits?.map((r) => [r.specialty, r]));
  const suggestedNames = new Map<string, string>();
  const usedNames = new Set(agents.map((a) => a.name.toLowerCase()));
  for (const t of report?.team ?? []) {
    if (recruited.has(t.id)) continue;
    let candidate = t.name;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase()))
      candidate = t.name + " " + suffix++;
    usedNames.add(candidate.toLowerCase());
    suggestedNames.set(t.id, candidate);
  }
  const proposedName = (id: string, fallback: string) =>
    names[id] ?? suggestedNames.get(id) ?? fallback;
  const picks = (report?.team ?? [])
    .filter((t) => !recruited.has(t.id) && selected[t.id] !== false)
    .map((t) => ({ id: t.id, name: proposedName(t.id, t.name).trim() }));
  async function add() {
    B(true);
    E("");
    try {
      const result = await api.command("addRecommendedTeam", {
        pack,
        revision: view?.revision,
        picks,
        binding,
        startAssignments,
      });
      const latest = await api.command("teamReview", { pack });
      V(latest);
      A(result);
    } catch (e) {
      E(problem(e));
    } finally {
      B(false);
    }
  }
  const scanning =
    !view ||
    ["queued", "running", "indexed", "interviewing", "planning"].includes(
      view.state,
    );
  const step = !homebase
    ? 0
    : !report
      ? 1
      : view?.state === "ready" ||
          view?.state === "planning" ||
          view?.failedStage === "planning"
        ? 3
        : 2;
  async function advance(
    action: "answerTeam" | "retryTeam" | "refreshTeamConnections",
    brief?: { goal: string; answers: string[] },
  ) {
    B(true);
    E("");
    try {
      V(await api.command(action, { pack, revision: view?.revision, brief }));
      refresh((r) => r + 1);
    } catch (e) {
      E(problem(e));
      throw e;
    } finally {
      B(false);
    }
  }
  return (
    <section className="team-review">
      <div className="team-heading">
        <div>
          <h2>Pack builder</h2>
          <p title={homebase}>
            {homebase ? homebase.split("/").pop() : "Pack homebase"}
          </p>
        </div>
        <Button onClick={design}>Design one agent</Button>
        {view?.state==="ready"&&<Button onClick={()=>reset(!resetting)}>Start over</Button>}
        {homebase && <Button onClick={graph}>Knowledge graph</Button>}
        {homebase && view && !scanning && (
          <Button disabled={pending} onClick={() => void rescan()}>
            <RefreshCw size={14} />
            Reindex homebase
          </Button>
        )}
      </div>
      {resetting && view?.state==='ready' && <section className="home-card"><h3>Restart the Pack builder?</h3><p>Reindex the homebase and start a new interview. Existing agents keep their chats.</p>
        <label><input type="checkbox" checked={archive} onChange={e=>setArchive(e.target.checked)}/> Also archive agents added by this recommendation and stop their work</label>
        <div className="actions"><Button disabled={pending} onClick={()=>{reset(false);setArchive(false)}}>Cancel</Button><Button variant="default" disabled={pending} onClick={async()=>{
          B(true);E("");try{V(await api.command('resetTeam',{pack,revision:view.revision,archive}));S({});N({});A(undefined);reset(false);setArchive(false);refresh(r=>r+1)}catch(e){E(problem(e))}finally{B(false)}
        }}>Restart builder</Button></div></section>}
      <ol className="ceremony-steps" aria-label="Pack setup progress">
        {["Homebase", "Index", "Interview", "Team"].map((label, i) => (
          <li
            key={label}
            aria-current={i === step ? "step" : undefined}
            data-done={i < step}
          >
            {i < step && <Check size={12} />} {label}
          </li>
        ))}
      </ol>
      {err && (
        <p role="alert" className="failure">
          {err}
        </p>
      )}
      {!homebase ? (
        <div className="team-empty">
          <FolderSearch />
          <h3>Choose a homebase</h3>
          <p>
            Wolfpack uses the project folder to recommend agents with work to own.
          </p>
          <Button onClick={edit}>Edit Pack</Button>
        </div>
      ) : !view || scanning ? (
        <div className="team-empty" role="status">
          <LoaderCircle className="team-spin" />
          <h3>{view?.phase || "Opening audit"}</h3>
          <p>
            {view?.state === "interviewing"
              ? "Your planner is inspecting the project to decide what to ask."
              : view?.state === "planning"
                ? "Your planner is matching responsibilities to your goals and the project evidence."
                : "Your index is saved as it grows. You can leave and come back."}
          </p>
        </div>
      ) : view.state === "failed" ? (
        <div className="team-empty" role="status">
          <FolderSearch />
          <p>{view.phase}</p>
          <Button
            disabled={pending}
            onClick={() => void advance("retryTeam").catch(() => {})}
          >
            Retry this step
          </Button>
          {report && (
            <Button
              disabled={pending}
              onClick={() =>
                void advance("refreshTeamConnections").catch(() => {})
              }
            >
              Refresh connections
            </Button>
          )}
          <Button onClick={edit}>Edit Pack</Button>
        </div>
      ) : (
        report && (
          <>
            {view.state === "questions" && (
              <Interview
                pack={pack}
                key={view.revision}
                id={view.revision!}
                model={view.model!}
                questions={view.questions ?? []}
                pending={pending}
                submit={(b) => advance("answerTeam", b)}
              />
            )}
            {view.state === "ready" && (
              <div className="ceremony-intro">
                <h3>Recommended team</h3>
                <p>{view.brief?.goal}</p>
              </div>
            )}
            <details className="team-evidence">
              <summary>
                <FolderSearch size={19} />
                <span>
                  Homebase audit
                  <small>
                    {report.coverage.indexed.toLocaleString()} files indexed ·{" "}
                    {report.coverage.edges.toLocaleString()} graph relationships
                    · {report.repos.length} Git{" "}
                    {report.repos.length === 1 ? "repository" : "repositories"}
                  </small>
                </span>
                <ChevronDown size={15} />
              </summary>
              <div>
                {report.description && <p>{report.description}</p>}
                <p>
                  {report.coverage.paths.toLocaleString()} paths inventoried ·{" "}
                  {report.coverage.skipped.toLocaleString()} binary, oversized
                  or unreadable files ·{" "}
                  {(report.coverage.bytes / 1024 / 1024).toFixed(1)} MB of
                  searchable text
                </p>
                {report.coverage.graphFiles.map((f) => (
                  <small key={f}>{f}</small>
                ))}
                {!!report.projectFacts?.length && <details><summary>Project configuration</summary>
                  {report.projectFacts.map((f,i)=><p key={i}>{f.kind} · {f.value} <small>{f.source}</small></p>)}
                </details>}
                {report.deployments.map((d) => (
                  <section key={d.provider + d.source}>
                    <strong>
                      {d.provider} · {d.state}
                    </strong>
                    <p>{d.detail}</p>
                    {d.records.length > 0 && (
                      <small>
                        {d.records.slice(0, 5).join(" · ")}
                        {d.records.length > 5 ? " · …" : ""}
                      </small>
                    )}
                    {d.issue && <small>{d.issue}</small>}
                  </section>
                ))}
                <Button
                  disabled={pending}
                  onClick={() =>
                    void advance("refreshTeamConnections").catch(() => {})
                  }
                >
                  Refresh connections
                </Button>
                {!!report.stack.length && <p>{report.stack.join(" · ")}</p>}
                {report.repos.length === 0 && (
                  <p>No Git checkout or linked GitHub repository found.</p>
                )}
                {report.repos.map((r) => (
                  <section key={r.path}>
                    <strong>
                      <GitBranch size={14} />
                      {r.path === "." ? "Homebase" : r.path}{" "}
                      {r.branch && "· " + r.branch}
                    </strong>
                    <p>
                      {r.gitIssue ||
                        r.commits +
                          " recent " +
                          (r.commits === 1 ? "commit" : "commits") +
                          " examined"}
                      {r.revision && " · " + r.revision}
                    </p>
                    {!!r.hotspots.length && (
                      <p>
                        Recent changes include{" "}
                        {r.hotspots
                          .slice(0, 3)
                          .map((h) => h.path)
                          .join(", ")}
                      </p>
                    )}
                    <p>
                      {!r.github
                        ? "No GitHub remote found."
                        : !r.github.available
                          ? r.github.repo +
                            " · GitHub unavailable. Check the connection or gh sign-in."
                          : r.github.repo +
                            " · " +
                            (r.github.issues !== undefined
                              ? r.github.issues +
                                " open issues · " +
                                r.github.pulls +
                                " open pull requests"
                              : r.github.items.length +
                                " recently updated open items sampled")}
                    </p>
                    {(["Issue", "PR"] as const)
                      .flatMap(
                        (kind) =>
                          r.github?.items
                            .filter((i) => i.kind === kind)
                            .slice(0, 2) ?? [],
                      )
                      .map((i) => (
                        <small key={i.kind + i.number}>
                          {i.kind} #{i.number} · {i.title}
                        </small>
                      ))}
                  </section>
                ))}
                <small>
                  {report.coverage.limited
                    ? "Scan limit reached. The recommendations cover the sampled portion."
                    : "Vendor, generated, ignored and sensitive files are excluded."}
                  {report.skipped > 0
                    ? " " + report.skipped + " items could not be sampled."
                    : ""}
                </small>
                <small>
                  {report.planner
                    ? "Planner · " +
                      report.planner +
                      " · " +
                      report.inspections +
                      " evidence queries."
                    : "Homebase index complete."}{" "}
                  {view.at && displayTime(view.at)}
                </small>
              </div>
            </details>
            {view.state === "ready" && (
              <>
                <div className="team-roster">
                  {report.team.map((t, i) => {
                    const member = recruited.get(t.id);
                    const assignment = view.assignments?.find(a => a.member === member?.id);
                    return (
                      <article key={t.id} className="team-proposal">
                        <div className="team-proposal-heading">
                          <Face agent={{ name: t.name, portrait_index: i }} />
                          <div>
                            <h3>
                              {member?.name ?? proposedName(t.id, t.name)}
                            </h3>
                            <small>{t.title}</small>
                          </div>
                          {member ? (
                            <span className="team-in-pack">
                              <Check size={14} />
                              {member.archived ? "Archived" : "In Pack"}
                            </span>
                          ) : (
                            <input
                              type="checkbox"
                              aria-label={"Include " + t.title}
                              checked={selected[t.id] !== false}
                              onChange={(e) =>
                                S({ ...selected, [t.id]: e.target.checked })
                              }
                            />
                          )}
                        </div>
                        <p>{t.role}</p>
                        <p className="team-assignment">
                          <strong>First assignment</strong> {assignment?.objective ?? t.firstTask}
                        </p>
                        <details>
                          <summary>Evidence{!member ? " & name" : ""}</summary>
                          {t.specialties && <p><strong>Ask me about</strong> {t.specialties}</p>}
                          {t.ownership && <p><strong>Owns</strong> {t.ownership}</p>}
                          <ul>
                            {(assignment?.evidence ?? t.evidence).map((text: string) => (
                              <li key={text}>{text}</li>
                            ))}
                          </ul>
                          {!member && (
                            <label>
                              Agent name
                              <input
                                value={proposedName(t.id, t.name)}
                                maxLength={60}
                                onChange={(e) =>
                                  N({ ...names, [t.id]: e.target.value })
                                }
                              />
                            </label>
                          )}
                        </details>
                        {assignment && <FirstAssignment pack={pack} assignment={assignment} chat={chat}/>}
                      </article>
                    );
                  })}
                </div>
                <footer className="team-footer">
                  {!!picks.length && <label>
                    <input type="checkbox" checked={startAssignments} onChange={e => setStartAssignments(e.target.checked)} />
                    Start their first assignments
                  </label>}
                  <Button
                    disabled={
                      pending || !picks.length || picks.some((p) => !p.name)
                    }
                    variant="default"
                    onClick={() => void add()}
                  >
                    {pending
                      ? "Adding…"
                      : picks.length
                        ? (startAssignments ? "Add and start " : "Add ") +
                          picks.length +
                          " " +
                          (picks.length === 1 ? "agent" : "agents")
                        : "Add agents"}
                  </Button>
                  <Button onClick={() => P(true)}>
                    Agent model · {binding.model}
                  </Button>
                  {!!added?.threads.length && (
                    <Button onClick={() => chat(added.threads[0])}>
                      Open agent chat
                    </Button>
                  )}
                  {!!added?.threads.length && (
                    <span role="status">
                      {added.threads.length} added to the Pack.
                    </span>
                  )}
                </footer>
              </>
            )}
          </>
        )
      )}
      {picker && (
        <ModelPicker
          creating
          pack={pack}
          active={binding}
          grants={[]}
          close={() => P(false)}
          apply={async (b) => {
            M(b);
            P(false);
          }}
          connect={async () => {}}
        />
      )}
    </section>
  );
}

function Interview({
  pack,
  id,
  model,
  questions,
  pending,
  submit,
}: {
  pack: string;
  id: string;
  model: string;
  questions: string[];
  pending: boolean;
  submit: (b: { goal: string; answers: string[] }) => Promise<void>;
}) {
  const key = "pack-builder-brief:" + id;
  const [draft, setDraft] = useState<{ goal: string; answers: string[] }>(
    () => {
      try {
        const d = JSON.parse(ownerInput(pack, key) ?? "null");
        if (
          d &&
          typeof d.goal === "string" &&
          Array.isArray(d.answers) &&
          d.answers.length === questions.length
        )
          return d;
      } catch {}
      return { goal: "", answers: questions.map(() => "") };
    },
  );
  function update(d: typeof draft) {
    setDraft(d);
    try {
      setOwnerInput(pack, key, JSON.stringify(d));
    } catch {}
  }
  return (
    <form
      className="ceremony-interview"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await submit(draft);
          setOwnerInput(pack, key, null);
        } catch {}
      }}
    >
      <header>
        <h3>What should this Pack accomplish?</h3>
        <p>
          {model} has reviewed the homebase. Your answers will shape the team
          and its first assignments.
        </p>
      </header>
      <label>
        Your goal
        <textarea
          autoFocus
          required
          rows={3}
          maxLength={5000}
          placeholder="What would a successful first milestone look like?"
          value={draft.goal}
          onChange={(e) => update({ ...draft, goal: e.target.value })}
        />
      </label>
      {questions.map((question, i) => (
        <label key={i}>
          {question}
          <textarea
            rows={2}
            maxLength={2500}
            placeholder="Optional"
            value={draft.answers[i]}
            onChange={(e) =>
              update({
                ...draft,
                answers: draft.answers.map((a, j) =>
                  i === j ? e.target.value : a,
                ),
              })
            }
          />
        </label>
      ))}
      <Button
        variant="default"
        disabled={pending || !draft.goal.trim()}
        type="submit"
      >
        Recommend my team
      </Button>
    </form>
  );
}
