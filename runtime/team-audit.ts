import { saveTeammateProfile } from './teammate-profile.ts';
import { discoverProjectFacts } from './toolkit/project.ts';
import type { ProjectFact } from './project-environment.ts';
import { captureFirstAssignments, firstAssignments, queueFirstAssignment } from './first-assignment.ts';
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { storedWorkspace } from "./pack-config.ts";
import { inventory } from "./team-evidence.ts";
import { projectOverview } from "./team-plan.ts";
import { DatabaseSync } from "node:sqlite";
import { indexInWorker, indexPath } from "./ceremony-index.ts";
import { deploymentContext } from "./ceremony-services.ts";
import { connectorTarget, storedConnector } from './toolkit/host.ts';
import {
  planStage,
  frontierModel,
  type Brief,
  type CeremonyReport,
} from "./team-tailor.ts";
import { bindingSchema, type Pack } from "./store.ts";

function deploymentsForPack(p: Pack, root: string, files: string[], signal: AbortSignal) {
  return deploymentContext(root, files, signal, connectorTarget(p, 'railway')
    ? () => storedConnector(p, 'railway', {}, signal)
    : undefined);
}

async function prepare(
  p: Pack,
  root: string,
  revision: string,
  signal: AbortSignal,
  phase: (s: string) => void,
  environment?: (root:string)=>Promise<ProjectFact[]>,
): Promise<CeremonyReport> {
  const inv = await inventory(p, root, signal, phase);
  const coverage = await indexInWorker(p, root, revision, inv, signal, phase);
  phase("Checking deployment services");
  const deployments = await deploymentsForPack(p, root, inv.files, signal);
  return {
    ...projectOverview(inv),
    projectFacts: await discoverProjectFacts(root,root,environment,undefined,signal),
    coverage,
    deployments,
    inspections: 0,
    landmarks: [
      ...new Set([
        ...inv.samples
          .filter((s) => s.kind !== "code")
          .slice(0, 60)
          .map((s) => s.path),
        ...inv.samples
          .filter((s) => s.kind === "code")
          .slice(0, 15)
          .map((s) => s.path),
        ...inv.files.slice(0, 12),
      ]),
    ],
  };
}
export type TeamView = {
  revision?: string;
  state: string;
  phase?: string;
  at?: number;
  report?: CeremonyReport | null;
  questions?: string[];
  brief?: Brief | null;
  failedStage?: string;
  model?: string;
  assignments?: ReturnType<typeof firstAssignments>;
  recruits?: {
    specialty: string;
    id: string;
    name: string;
    archived: number;
  }[];
};
export function teamReview(p: Pack): TeamView {
  const r = p.rows(
    "select * from team_audit where homebase=?",
    storedWorkspace(p).homebase,
  )[0];
  if (!r) return { state: "unconfigured" };
  return {
    revision: r.revision,
    state: r.state,
    phase: r.phase,
    at: r.at,
    model: frontierModel,
    failedStage: r.failed_stage,
    report: r.report ? JSON.parse(r.report) : null,
    questions: r.questions ? JSON.parse(r.questions) : [],
    brief: r.answers ? JSON.parse(r.answers) : null,
    assignments: firstAssignments(p),
    recruits: p.rows(
      "select r.specialty,a.id,a.name,exists(select 1 from removed_members m where m.member=a.id) archived from team_recruits r join agents a on a.id=r.member",
    ) as TeamView["recruits"],
  };
}
const briefSchema = z
  .object({
    goal: z
      .string()
      .trim()
      .min(1, "Describe what you want the Pack to accomplish.")
      .max(5000),
    answers: z.array(z.string().trim().max(2500)).max(5),
  })
  .strict();
const runnable = ["queued", "running", "interviewing", "planning"];
function queueAudit(p:Pack,home:string,entered:boolean) {
  p.run("insert or replace into team_audit(id,revision,homebase,state,phase,at,entered) values(1,?,?,'queued','Opening homebase',?,?)",
    randomUUID(),home,Date.now(),Number(entered))
}
export function resetRecommendation(p:Pack,revision:string,archive:boolean) {
  return p.tx(()=>{
    const home=storedWorkspace(p).homebase
    const row=p.rows('select revision,state from team_audit where homebase=?',home)[0]
    if(!row || row.revision!==revision || row.state!=='ready')
      throw Error('Reopen the current recommendation before starting over.')
    p.run(captureFirstAssignments)
    const members=archive?p.rows(`select a.id from team_recruits r join active_agents a on a.id=r.member
      join first_assignments f on f.member=a.id where f.revision=?`,revision).map(a=>a.id):[]
    for(const id of members) p.removeMember(id)
    p.run('delete from team_recruits')
    queueAudit(p,home,true)
    return members
  })
}
export class TeamAudits {
  private pending = new Set<Pack>();
  private running = new Map<Pack, AbortController>();
  private environment?: (root:string)=>Promise<ProjectFact[]>;
  private prepare: typeof prepare;
  private plan: typeof planStage;
  constructor(
    deps: { prepare?: typeof prepare; plan?: typeof planStage; environment?: (root:string)=>Promise<ProjectFact[]> } = {},
  ) {
    this.environment = deps.environment;
    this.prepare = deps.prepare ?? prepare;
    this.plan = deps.plan ?? planStage;
  }
  sync(p: Pack, refresh = false) {
    const home = storedWorkspace(p).homebase,
      row = p.rows("select * from team_audit")[0];
    if (!home || !row || home !== row.homebase || refresh) {
      this.running.get(p)?.abort();
      this.pending.delete(p);
      if (!home) {
        p.run("delete from team_audit");
        void this.cleanup(p);
        return;
      }
      queueAudit(p,home,refresh);
      this.wake(p);
    } else if (
      runnable.includes(row.state) ||
      (row.entered && row.state === "indexed")
    )
      this.wake(p);
  }
  private async cleanup(p: Pack) {
    // Only remove completed or abandoned ceremony indexes in this Pack.
    for (const f of await fs.readdir(p.dir).catch(() => [] as string[])) {
      if (!/^ceremony-[a-f0-9-]{36}\.sqlite(?:-journal)?$/.test(f)) continue;
      if (!p.db.isOpen) return;
      const current = p.rows("select revision from team_audit")[0]?.revision;
      if (!f.startsWith("ceremony-" + current + "."))
        await fs.rm(join(p.dir, f), { force: true }).catch(() => {});
    }
  }
  enter(p: Pack) {
    p.run(
      "update team_audit set entered=1 where homebase=?",
      storedWorkspace(p).homebase,
    );
    this.sync(p);
    return teamReview(p);
  }
  answer(p: Pack, revision: unknown, input: unknown) {
    const view = teamReview(p),
      brief = briefSchema.parse(input);
    if (
      !view.revision ||
      view.state !== "questions" ||
      view.revision !== revision ||
      brief.answers.length !== view.questions?.length
    )
      throw Error("This interview changed. Open the current questions.");
    p.run(
      "update team_audit set answers=?,state='planning',phase='Reading your brief' where revision=?",
      JSON.stringify(brief),
      view.revision,
    );
    this.wake(p);
    return teamReview(p);
  }
  async connections(p: Pack, revision: unknown) {
    const view = teamReview(p);
    if (
      !view.revision ||
      view.revision !== revision ||
      !view.report ||
      !["questions", "ready", "failed"].includes(view.state)
    )
      throw Error("Open the current Pack builder to refresh connections.");
    const db = new DatabaseSync(indexPath(p, view.revision), {
      readOnly: true,
    });
    let files: string[];
    try {
      files = db
        .prepare(
          "select path from paths where lower(path) like '%railway.%' or lower(path) like '%fly%.toml'",
        )
        .all()
        .map((r) => String(r.path));
    } finally {
      db.close();
    }
    const result = await deploymentsForPack(
      p, storedWorkspace(p).homebase, files, AbortSignal.timeout(45000),
    );
    const homebase=storedWorkspace(p).homebase;
    const facts=await discoverProjectFacts(homebase,homebase,this.environment);
    p.run(
      "update team_audit set report=json_set(report,'$.deployments',json(?),'$.projectFacts',json(?)) where revision=? and state=?",
      JSON.stringify(result),JSON.stringify(facts),
      view.revision,
      view.state,
    );
    return teamReview(p);
  }
  retry(p: Pack, revision: unknown) {
    const view = teamReview(p);
    if (
      !view.revision ||
      view.revision !== revision ||
      view.state !== "failed" ||
      !runnable.includes(view.failedStage ?? "")
    )
      throw Error("Open the current ceremony before retrying.");
    p.run(
      "update team_audit set state=failed_stage,failed_stage=null,phase=? where revision=?",
      "Retrying this step",
      view.revision,
    );
    this.wake(p);
    return teamReview(p);
  }
  private wake(p: Pack) {
    this.pending.add(p);
    this.drain();
  }
  private drain() {
    for (const p of this.pending) {
      if (this.running.size >= 2) break;
      if (this.running.has(p)) continue;
      this.pending.delete(p);
      if (!p.db.isOpen) continue;
      const control = new AbortController();
      this.running.set(p, control);
      void this.execute(p, control.signal).finally(() => {
        this.running.delete(p);
        this.drain();
      });
    }
  }
  private async execute(p: Pack, signal: AbortSignal) {
    const r = p.rows("select * from team_audit")[0];
    if (!r) return;
    const rev = r.revision,
      phase = (s: string) => {
        signal.throwIfAborted();
        p.run("update team_audit set phase=? where revision=?", s, rev);
      };
    let step = r.state;
    try {
      let report: CeremonyReport | null = r.report
        ? JSON.parse(r.report)
        : null;
      if (step === "queued" || step === "running") {
        step = "running";
        p.run("update team_audit set state='running' where revision=?", rev);
        report = await this.prepare(p, r.homebase, rev, signal, phase, this.environment);
        signal.throwIfAborted();
        p.run(
          "update team_audit set state='indexed',report=?,phase='Homebase indexed',at=? where revision=?",
          JSON.stringify(report),
          Date.now(),
          rev,
        );
        await this.cleanup(p);
        if (!p.db.isOpen) return;
        signal.throwIfAborted();
        step = "indexed";
      }
      if (step === "indexed") {
        if (
          !p.rows("select entered from team_audit where revision=?", rev)[0]
            ?.entered
        )
          return;
        step = "interviewing";
        p.run(
          "update team_audit set state='interviewing' where revision=?",
          rev,
        );
      }
      if ((step !== "interviewing" && step !== "planning") || !report) return;
      const q = r.questions ? JSON.parse(r.questions) : [],
        brief = r.answers ? JSON.parse(r.answers) : null;
      const result = await this.plan(
        p,
        rev,
        step === "interviewing" ? "interview" : "roster",
        report,
        q,
        brief,
        signal,
        phase,
      );
      signal.throwIfAborted();
      report = {
        ...report,
        team: result.team,
        planner: frontierModel,
        inspections: report.inspections + result.inspections,
      };
      p.run(
        "update team_audit set state=?,report=?,questions=?,phase=?,at=? where revision=?",
        step === "interviewing" ? "questions" : "ready",
        JSON.stringify(report),
        JSON.stringify(result.questions),
        "",
        Date.now(),
        rev,
      );
    } catch (e) {
      if (signal.aborted || !p.db.isOpen) return;
      const message = e instanceof Error ? e.message : "";
      const actionable =
        /^(Sign in|Install Codex|Codex (?:account|reported|could)|Couldn’t read the Codex|This Mac|This model|Choose an accessible|The homebase|Cannot read this homebase|The planner could)/.test(
          message,
        )
          ? message
          : step === "running"
            ? "Indexing could not finish. Check the homebase and available disk space, then retry."
            : "The frontier planner could not finish this step. Your progress is saved. Retry to continue.";
      p.run(
        "update team_audit set state='failed',phase=?,failed_stage=?,at=? where revision=?",
        actionable,
        step,
        Date.now(),
        rev,
      );
    }
  }
}
const selection = z
  .array(
    z
      .object({
        id: z.string().max(4096),
        name: z.string().trim().min(1).max(60),
      })
      .strict(),
  )
  .min(1)
  .max(8);
export function addRecommendedTeam(
  p: Pack,
  revision: unknown,
  requested: unknown,
  binding: unknown,
  startAssignments = false,
) {
  const picks = selection.parse(requested),
    model = bindingSchema.parse(binding);
  return p.tx(() => {
    const row = p.rows(
      "select report from team_audit where revision=? and state='ready' and homebase=?",
      z.uuid().parse(revision),
      storedWorkspace(p).homebase,
    )[0];
    if (!row)
      throw Error("This recommendation has changed. Review the current team.");
    const report = JSON.parse(row.report) as CeremonyReport,
      threads: string[] = [];
    for (const pick of picks) {
      const role = report.team.find((r) => r.id === pick.id);
      if (!role) throw Error("Select a role from the current recommendation.");
      if (
        p.rows("select 1 from team_recruits where specialty=?", role.id).length
      )
        continue;
      if (/[\x00-\x1f\x7f]/.test(pick.name))
        throw Error("Use a single line for each agent name.");
      const thread = p.agent(
        pick.name,
        role.title + ". " + role.role,
        pick.name[0].toUpperCase(),
        model,
      );
      const member = p.one("select owner from threads where id=?", thread).owner;
      p.run("insert into team_recruits values(?,?)", role.id, member);
      saveTeammateProfile(p, member, role.specialties ?? role.title, role.ownership ?? role.role.slice(0, 360));
      threads.push(thread);
    }
    p.run(captureFirstAssignments);
    if (startAssignments) {
      for (const thread of threads) {
        const entry = p.rows("select a.member,a.revision from first_assignments a join threads h on h.owner=a.member where h.id=?", thread)[0];
        if (entry) queueFirstAssignment(p, entry.member, entry.revision);
      }
    }
    return { threads };
  });
}
