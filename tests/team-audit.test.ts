import { startFirstAssignment, assignmentBrief } from '../runtime/first-assignment.ts';
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pack } from "../runtime/store.ts";
import { saveWorkspace, resolveWorkspace } from "../runtime/pack-config.ts";
import {
  TeamAudits,
  teamReview,
  addRecommendedTeam,
} from "../runtime/team-audit.ts";
import { inventory, githubSlug } from "../runtime/team-evidence.ts";
import { projectOverview } from "../runtime/team-plan.ts";
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { DatabaseSync } from "node:sqlite";
import {
  buildIndex,
  indexPath,
  indexLookup,
} from "../runtime/ceremony-index.ts";
import { planStage } from "../runtime/team-tailor.ts";

const binding = { provider: "ollama" as const, model: "llama3.2:3b" };
function fixture(t: import("node:test").TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wolf-team-"))),
    base = join(root, "profile", "packs"),
    repo = join(root, "homebase");
  mkdirSync(repo);
  const packs: Pack[] = [];
  const open = (id = randomUUID()) => {
    const p = new Pack(base, id, "Field");
    packs.push(p);
    return p;
  };
  const p = open();
  const set = (folder: string, pack = p) =>
    saveWorkspace(
      pack,
      "Field",
      resolveWorkspace({ homebase: folder }, base).settings,
    );
  const file = (rel: string, body: string) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  };
  t.after(() => {
    for (const p of packs) if (p.db.isOpen) p.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  set(repo);
  return { root, repo, p, open, set, file };
}
async function finished(p: Pack, state = "ready") {
  for (let i = 0; i < 200; i++) {
    const row = teamReview(p);
    if (row.state === state) {
      assert(row.report && row.revision);
      return { ...row, report: row.report, revision: row.revision };
    }
    await delay(10);
  }
  throw Error("Audit did not complete");
}
test("a real Git project, nested packages and matching GitHub backlog drive the audit", async (t) => {
  const { p, repo, file, root } = fixture(t);
  file(
    "apps/portal/package.json",
    JSON.stringify({ dependencies: { react: "19", vite: "8" } }),
  );
  file("apps/portal/src/App.tsx", "export const App = () => <main/>");
  file("apps/portal/src/index.ts", 'export {App} from "./App"');
  file(
    "README.md",
    "# Portal\nA customer dashboard for scheduling community events.",
  );
  file(".gitignore", "ignored/\n*.log");
  file(".github/workflows/ci.yml", "name: CI\non: push");
  file("ignored/datasets/results.csv", "SENTINEL");
  file(".env", "SENTINEL");
  file("node_modules/demo/index.ts", "SENTINEL");
  writeFileSync(join(root, "outside.md"), "SENTINEL");
  symlinkSync(join(root, "outside.md"), join(repo, "link.md"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        ...args,
      ],
      { stdio: "pipe" },
    );
  git("init", "-q");
  git("add", "README.md", "apps", ".github");
  git("commit", "--no-gpg-sign", "-qm", "Start portal");
  git("remote", "add", "origin", "git@github.com:example/portal.git");
  file("apps/portal/src/App.tsx", "export const App = () => <button/>");
  git("commit", "--no-gpg-sign", "-qam", "Add interaction");
  const seen: string[] = [];
  const input = await inventory(
    p,
    repo,
    new AbortController().signal,
    () => {},
    async (slug) => {
      seen.push(slug);
      return {
        available: true,
        repo: slug,
        issues: 1,
        pulls: 0,
        items: [
          {
            kind: "Issue",
            number: 7,
            title: "Accessibility regression in the portal",
            labels: ["accessibility"],
          },
        ],
      };
    },
  );
  assert.equal(input.files.length, 5);
  assert(!JSON.stringify(input).includes("SENTINEL"));
  assert.deepEqual(seen, ["example/portal"]);
  assert.equal(input.repos[0].commits, 2);
  assert.equal(input.repos[0].hotspots[0].path, "apps/portal/src/App.tsx");
  const result = projectOverview(input);
  assert(result.stack.includes("React"));
  assert.match(result.description, /customer dashboard/);
  assert.equal(result.team.length, 0);
  const revision = randomUUID();
  const stats = await buildIndex(
    p,
    repo,
    revision,
    input,
    new AbortController().signal,
    () => {},
  );
  assert.equal(stats.indexed, 5);
  const db = new DatabaseSync(indexPath(p, revision), { readOnly: true });
  try {
    assert.match(
      JSON.stringify(
        indexLookup(db, {
          kind: "search",
          query: "customer dashboard",
          source: "",
          offset: 0,
        }),
      ),
      /README.md/,
    );
    assert.match(
      JSON.stringify(
        indexLookup(db, { kind: "graph", query: "App", source: "", offset: 0 }),
      ),
      /imports/,
    );
    assert(
      !JSON.stringify(
        indexLookup(db, {
          kind: "read",
          source: "../outside.md",
          query: "",
          offset: 0,
        }),
      ).includes("SENTINEL"),
    );
  } finally {
    db.close();
  }
  for (const value of [
    "https://github.com.evil.test/a/b",
    "ssh://evil.test/a/b",
    "https://github.com/owner/..",
    "https://token@github.com/a/b",
    "file:///private/data",
  ])
    assert.equal(githubSlug(value), undefined);
});
test("the frontier planner repairs malformed output and accepts six verified references on one role", async (t) => {
  const { p, repo, file } = fixture(t);
  const paths = Array.from({ length: 6 }, (_, i) => "chapter-" + i + ".md");
  paths.forEach((path) => file(path, "# Field guide"));
  const signal = new AbortController().signal;
  const inv = await inventory(p, repo, signal, () => {});
  const rev = randomUUID();
  const coverage = await buildIndex(p, repo, rev, inv, signal, () => {});
  const role = {
    id: "editor",
    name: "Iris",
    title: "Field editor",
    role: "Maintain the field guide.",
    firstTask: "Review all six chapters.",
    evidence: paths,
  };
  const replies = [
    JSON.stringify({
      inspect: [{ kind: "paths", source: "", query: "chapter", offset: 0 }],
      team: [],
    }),
    JSON.stringify({ inspect: [], team: [{ ...role, id: "Invalid slug" }] }),
    JSON.stringify({ inspect: [], team: [role] }),
  ];
  const result = await planStage(
    p,
    rev,
    "roster",
    {
      ...projectOverview(inv),
      coverage,
      deployments: [],
      landmarks: paths,
      inspections: 0,
    },
    [],
    { goal: "Publish the field guide", answers: [] },
    signal,
    () => {},
    async (input) => {
      if (replies.length === 1) assert.match(input.prompt, /team\.0\.id/);
      return { id: "fixture", text: replies.shift()!, draft: undefined };
    },
  );
  assert.deepEqual(result.team[0].evidence, paths);
  assert.equal(result.inspections, 1);
});
test("history respects the selected subtree, supports linked worktrees and skips unrelated Git pointers", async (t) => {
  const { p, root, repo, file } = fixture(t);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        ...args,
      ],
      { stdio: "pipe" },
    );
  file("app/main.ts", "export const sample = true");
  file("sibling.md", "# Other area");
  git("init", "-q");
  git("add", ".");
  git("commit", "--no-gpg-sign", "-qm", "Initial project");
  const scan = (dir: string) =>
    inventory(p, dir, new AbortController().signal, () => {});
  const subtree = await scan(join(repo, "app"));
  assert.deepEqual(
    subtree.repos[0].hotspots.map((h) => h.path),
    ["main.ts"],
  );
  const linked = join(root, "linked");
  git("worktree", "add", "-qb", "team-audit-branch", linked);
  assert.equal((await scan(linked)).repos[0].branch, "team-audit-branch");
  const fake = join(root, "unrelated");
  mkdirSync(fake);
  symlinkSync(join(repo, ".git"), join(fake, ".git"));
  assert.equal((await scan(fake)).repos.length, 0);
  rmSync(join(fake, ".git"));
  writeFileSync(
    join(fake, ".git"),
    "gitdir: " + join(repo, ".git", "worktrees", "linked"),
  );
  assert.equal((await scan(fake)).repos.length, 0);
});
test("read-only audit recovers, proposals are Pack-scoped and selected memberships are atomic and repeatable", async (t) => {
  const { p, repo, file, open, set, root } = fixture(t);
  file("studies/field.bib", "@book{ref}");
  file(
    "studies/notes.md",
    "# Research\nInterview findings from field research and experiment planning.",
  );
  let calls = 0;
  const plan: typeof planStage = async (_p, _rev, stage, _report, q, brief) => {
    if (stage === "interview") {
      calls++;
      return {
        questions: ["Which field outcome matters most?"],
        team: [],
        inspections: 1,
      };
    }
    assert(brief?.goal);
    return {
      questions: q,
      inspections: 1,
      team: ["research", "editor"].map((id) => ({
        id,
        name: id,
        title: id,
        role: "Own the research brief.",
        firstTask: brief.goal,
        evidence: ["studies/notes.md"],
      })),
    };
  };
  const audit = new TeamAudits({ plan });
  audit.sync(p);
  const indexed = await finished(p, "indexed");
  assert.throws(
    () =>
      addRecommendedTeam(
        p,
        indexed.revision,
        [{ id: "research", name: "Early" }],
        binding,
      ),
    /changed/,
  );
  audit.enter(p);
  const review = await finished(p, "questions");
  assert.throws(() =>
    audit.answer(p, review.revision, { goal: "", answers: [""] }),
  );
  const answer = {
    goal: "Prepare a field survey",
    answers: ["Interview quality"],
  };
  audit.answer(p, review.revision, answer);
  const view = await finished(p);
  assert.equal(calls, 1);
  assert.equal(p.rows("select * from active_agents").length, 0);
  const roles = view.report.team;
  assert(roles.some((r: { id: string }) => r.id === "research"));
  const picks = roles
    .slice(0, 2)
    .map((t: { id: string; name: string }) => ({ id: t.id, name: t.name }));
  const other = open();
  set(repo, other);
  assert.throws(
    () => addRecommendedTeam(other, view.revision, picks, binding),
    /changed/,
  );
  assert.throws(
    () =>
      addRecommendedTeam(
        p,
        view.revision,
        [picks[0], { id: "forged", name: "Fake" }],
        binding,
      ),
    /current recommendation/,
  );
  assert.equal(p.rows("select * from active_agents").length, 0);
  other.run("insert into team_audit(id,revision,homebase,state,phase,report,at,questions,answers) select 1,?,?,'ready','ready',?,?,?,?", view.revision,repo,JSON.stringify(view.report),Date.now(),JSON.stringify(review.questions),JSON.stringify(answer));
  const batch=addRecommendedTeam(other,view.revision,picks,binding,true);
  assert.equal(batch.threads.length,picks.length);
  assert.equal(teamReview(other).assignments?.filter(x=>x.state==='queued').length,picks.length);
  assert.equal(addRecommendedTeam(other,view.revision,picks,binding,true).threads.length,0);
  assert.equal(other.one("select count(*) n from tasks").n,picks.length);
  p.agent("Existing", "Existing agent", "E", binding);
  assert.throws(
    () =>
      addRecommendedTeam(
        p,
        view.revision,
        [{ ...picks[0], name: "Existing" }],
        binding,
      ),
    /already uses/,
  );
  const { threads } = addRecommendedTeam(p, view.revision, picks, binding);
  assert.equal(threads.length, picks.length);
  assert.equal(
    addRecommendedTeam(p, view.revision, picks, binding).threads.length,
    0,
  );
  // Upgrade a previously accepted roster without re-running the planner.
  p.db.exec('drop table first_assignments; pragma user_version=31');
  const migrated = open(p.id as ReturnType<typeof randomUUID>);
  const member = teamReview(migrated).assignments![0];
  assert.equal(member.task,null);
  assert.throws(()=>startFirstAssignment(other,member.member,member.revision));
  const started=startFirstAssignment(migrated,member.member,member.revision);
  assert.deepEqual(startFirstAssignment(p,member.member,member.revision),started);
  const task=p.one('select * from tasks where id=?',started.task);
  assert.equal(task.state,'queued');
  const context=assignmentBrief(p,task.owner,task.id,task.thread);
  assert(context?.includes(answer.goal) && context.includes('Interview quality') && context.includes('studies/notes.md'));
  assert.equal(assignmentBrief(p,member.member,task.id,'unrelated'),undefined);
  assert.equal(p.one('select count(*) n from tasks where root=?',task.root).n,1);
  const later=p.task(task.root, task.owner, task.thread, 'Unrelated follow-up', 'completed');
  assert.equal(assignmentBrief(p,task.owner,later,task.thread),undefined);
  migrated.db.close();
  audit.sync(p, true);
  const nextInterview = await finished(p, "questions");
  audit.answer(p, nextInterview.revision, answer);
  const next = await finished(p);
  assert.notEqual(next.revision, view.revision);
  assert.deepEqual(
    addRecommendedTeam(p, next.revision, picks, binding).threads,
    [],
  );
  const id = p.id;
  p.db.close();
  const reopened = open(id as ReturnType<typeof randomUUID>);
  audit.sync(reopened);
  assert.equal(teamReview(reopened).state, "ready");
  assert.deepEqual(startFirstAssignment(reopened,member.member,member.revision),started);
  assert.equal(reopened.one("select count(*) n from events where task=? and author='owner'",started.task).n,1);
  assert.equal(calls, 2);
  assert.equal(teamReview(reopened).recruits?.length, picks.length);
  const newDir = join(root, "new");
  mkdirSync(newDir);
  set(newDir, reopened);
  audit.sync(reopened);
  await finished(reopened, "indexed");
  assert.throws(
    () => addRecommendedTeam(reopened, next.revision, picks, binding),
    /changed/,
  );
  set("", reopened);
  audit.sync(reopened);
  assert.equal(teamReview(reopened).state, "unconfigured");
});
test("changing homebase mid-audit cannot publish the old team, and an empty project gets an honest starting point", async (t) => {
  const { p, root, set, repo } = fixture(t);
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  const deps: ConstructorParameters<typeof TeamAudits>[0] = {
    prepare: async (p, h, rev, signal, phase) => {
      if (h === repo) await wait;
      const inv = await inventory(p, h, signal, phase);
      return {
        ...projectOverview(inv),
        coverage: await buildIndex(p, h, rev, inv, signal, phase),
        deployments: [],
        landmarks: [],
        inspections: 0,
      };
    },
    plan: async () => {
      throw Error("Sign in with ChatGPT in Codex on this Mac, then refresh.");
    },
  };
  const audit = new TeamAudits(deps);
  audit.sync(p);
  const dir = join(root, "new");
  mkdirSync(dir);
  set(dir);
  audit.sync(p);
  release();
  const view = await finished(p, "indexed");
  assert.equal(view.report.coverage.indexed, 0);
  assert.equal(view.report.team.length, 0);
  audit.enter(p);
  const failed = await finished(p, "failed");
  assert.match(failed.phase!, /Sign in/);
  assert.equal(failed.failedStage, "interviewing");
  p.run("update team_audit set state='running',report=null,entered=0");
  new TeamAudits(deps).sync(p);
  assert.equal((await finished(p, "indexed")).report.files, 0);
});

test("the searchable index covers the whole fixture, resumes committed batches and imports only in-scope graph evidence", async (t) => {
  const { p, repo, file } = fixture(t);
  for (let i = 0; i < 350; i++)
    file(
      "lib/unit" + i + ".py",
      i === 349
        ? "from schedules import calendar\nlate_harbor_marker = True"
        : "import datetime",
    );
  file(".gitignore", "ignored/");
  file("ignored/record.md", "unlisted");
  file("prod.env", "EXAMPLE=unlisted");
  file(
    "graphify-out/graph.json",
    JSON.stringify({
      nodes: [
        { id: "a", label: "harbor", source_file: "lib/unit1.py" },
        { id: "b", label: "calendar", source_file: "lib/unit349.py" },
        { id: "x", label: "out of scope", source_file: "ignored/record.md" },
      ],
      links: [
        {
          source: "a",
          target: "b",
          relation: "calls",
          confidence: "EXTRACTED",
        },
        { source: "a", target: "x", relation: "calls" },
      ],
    }),
  );
  const revision = randomUUID(),
    abort = new AbortController(),
    input = await inventory(p, repo, abort.signal, () => {});
  await assert.rejects(
    buildIndex(p, repo, revision, input, abort.signal, (s) => {
      if (s.startsWith("Indexing ")) abort.abort();
    }),
  );
  const partial = new DatabaseSync(indexPath(p, revision), { readOnly: true });
  assert(
    Number(partial.prepare("select position from checkpoint").get()!.position) >
      0,
  );
  partial.close();
  p.run("insert or replace into team_audit(id,revision,homebase,state,phase,at) values(1,?,?,'running','Indexing',?)",revision,repo,Date.now());
  const liveGraph=await toolkitCommand(p,'toolkitGraph',{});
  const progress=liveGraph.indexing.find((j:any)=>j.label==='Homebase audit');
  assert(progress.done>0 && progress.done<progress.total);
  const latestPath = input.files[progress.done - 1];
  assert(liveGraph.nodes.some((n:any)=>n.kind==='file' && n.detail===latestPath));
  const result = await buildIndex(
    p,
    repo,
    revision,
    input,
    new AbortController().signal,
    () => {},
  );
  assert.equal(result.indexed, 350);
  const completedGraph=await toolkitCommand(p,'toolkitGraph',{query:'harbor'});
  assert.equal(completedGraph.audit.indexed,350);
  assert(completedGraph.edges.some((e:any)=>e.relation==='calls · EXTRACTED'));
  assert.doesNotMatch(JSON.stringify(completedGraph),/ignored\/record|out of scope/);
  assert.deepEqual(result.graphFiles, ["graphify-out/graph.json"]);
  const db = new DatabaseSync(indexPath(p, revision), { readOnly: true });
  try {
    const query = (kind: string, query: string) =>
      JSON.stringify(indexLookup(db, { kind, query, source: "", offset: 0 }));
    assert.match(query("search", "late_harbor_marker"), /unit349.py/);
    assert.match(query("graph", "harbor"), /calendar/);
    assert(!query("graph", "harbor").includes("out of scope"));
    assert(!query("paths", ".env").includes("prod.env"));
    assert.equal(db.prepare("select count(*) n from documents").get()!.n, 350);
  } finally {
    db.close();
  }
});
