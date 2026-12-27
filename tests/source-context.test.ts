import {
  decideDocument,
  documentReview,
} from "../runtime/document-proposals.ts";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pack, limits } from "../runtime/store.ts";
import { Engine } from "../runtime/engine.ts";
import { readWorking, editWorking } from "../runtime/working-note.ts";
import {
  readMemory,
  shareMemory,
  saveMemory,
} from "../runtime/private-memory.ts";
import { citationDetails } from "../runtime/source-context.ts";

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "wolfpack-source-context-")),
    id = randomUUID();
  let p = new Pack(base, id, "Research");
  const binding = { provider: "ollama", model: "fixture" } as const;
  const chat = p.agent("Alice", "Lead", "A", binding),
    bob = p.agent("Bob", "Research", "B", binding);
  const note = join(p.knowledgeDir(), "Schedule.md");
  writeFileSync(note, "DEPART-OLD-298");
  const calls: string[] = [];
  let answers: (string | (() => string))[] = [];
  function engine() {
    return new Engine(new Set([p]), async (op, a) => {
      assert.equal(op, "provider");
      calls.push(a.body);
      const next = answers.shift();
      assert(next, "Unexpected model request");
      const answer = typeof next === "function" ? next() : next;
      const save = answer.startsWith("SAVE:");
      const tool = answer === "LOOKUP" || save;
      const delta = tool
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_" + calls.length,
                type: "function",
                function: {
                  name: save ? "save_working_note" : "knowledge_search",
                  arguments: save
                    ? JSON.stringify({ text: answer.slice(5) })
                    : '{"query":"Schedule"}',
                },
              },
            ],
          }
        : { role: "assistant", content: answer };
      const chunk = (delta: object, finish_reason: string | null) =>
        "data: " +
        JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          created: 1,
          model: "fixture",
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n";
      return {
        type: "text/event-stream",
        content:
          chunk(delta, null) +
          chunk({}, tool ? "tool_calls" : "stop") +
          "data: [DONE]\n\n",
      };
    });
  }
  async function execute(...reply: typeof answers) {
    answers = reply;
    const task = p.claim()!;
    assert(task);
    await engine().run(p, task, new AbortController());
    return {
      task: task.id,
      state: p.one("select state from tasks where id=?", task.id).state,
      segment: p.rows(
        "select * from segments where task=? order by rowid desc limit 1",
        task.id,
      )[0],
    };
  }
  async function turn(thread: string, ...reply: typeof answers) {
    p.message(thread, "What is the dispatch schedule?");
    const run = await execute(...reply);
    assert.equal(
      run.state,
      "completed",
      JSON.stringify(p.rows("select body from events where kind='error'")),
    );
    return run.segment;
  }
  t.after(() => {
    p.db.close();
    rmSync(base, { recursive: true, force: true });
  });
  return {
    get p() {
      return p;
    },
    chat,
    bob,
    note,
    calls,
    turn,
    execute,
    reopen() {
      p.db.close();
      p = new Pack(base, id);
    },
  };
}

test("resumed sessions discard tool text, later paraphrases and stale checkpoint fields while retaining independent replies and effects", async (t) => {
  const f = fixture(t);
  const independent = await f.turn(f.bob, "unrelated Bob reply");
  const before = await f.turn(f.chat, "independent Alice detail");
  const cited = await f.turn(f.chat, "LOOKUP", "The first boat is Tangerine.");
  assert(f.calls.at(-1)!.includes("DEPART-OLD-298"));
  assert.equal(before.native, cited.native);
  const summary = await f.turn(f.chat, "My summary uses a copper boat.");
  assert.equal(cited.native, summary.native);
  const p = f.p,
    owner = p.one("select owner from threads where id=?", f.chat).owner;
  const event = p.one(
    "select id from events where task=? and author=? and kind='text'",
    cited.task,
    owner,
  ).id;
  assert.equal(citationDetails(p, event, f.chat)[0].status, "current");
  const op = randomUUID();
  p.run(
    "insert into operations values(?,?,'note',?,'completed')",
    op,
    cited.task,
    JSON.stringify({ title: "LEAKED OP DRAFT" }),
  );
  p.run(
    "insert into cards(id,task,kind,scope,state,answer) values(?,?,'choice',?,'submitted',?)",
    randomUUID(),
    cited.task,
    '{"prompt":"LEAKED CHOICE"}',
    '{"options":["LEAKED OPTION"]}',
  );
  writeFileSync(f.note, "DEPART-NEW-534");
  assert.equal(citationDetails(p, event, f.chat)[0].status, "updated");
  const fresh = await f.turn(f.chat, "The replacement boat is Violet.");
  const request = f.calls.at(-1)!;
  assert.notEqual(fresh.native, cited.native);
  for (const old of [
    "DEPART-OLD-298",
    "Tangerine",
    "copper boat",
    "LEAKED OP",
    "LEAKED CHOICE",
    "LEAKED OPTION",
  ])
    assert(!request.includes(old), old);
  for (const kept of [
    "DEPART-NEW-534",
    "independent Alice detail",
    op,
    "completed",
  ])
    assert(request.includes(kept), kept);
  const [current] = JSON.parse(fresh.manifest).knowledge;
  assert.equal(current.version, p.knowledge.detail(current.id).head);
  assert.equal((await f.turn(f.chat, "Still current.")).native, fresh.native);
  f.reopen();
  unlinkSync(f.note);
  const gone = await f.turn(f.chat, "No current source.");
  assert.notEqual(gone.native, fresh.native);
  for (const old of [
    "DEPART-NEW-534",
    "Violet",
    "DEPART-OLD-298",
    "Tangerine",
    "copper boat",
    "Still current.",
  ])
    assert(!f.calls.at(-1)!.includes(old), old);
  assert.equal(citationDetails(f.p, event, f.chat)[0].status, "unavailable");
  assert.deepEqual(citationDetails(f.p, event, f.bob), []);
  assert.equal(
    (await f.turn(f.bob, "Still independent.")).native,
    independent.native,
  );
  assert.equal(
    f.p.one(
      "select count(*) n from operations where id=? and state='completed'",
      op,
    ).n,
    1,
  );
});

test("a note retired during a tool turn stays out of the next provider request", async (t) => {
  const f = fixture(t);
  await f.turn(f.chat, "LOOKUP", () => {
    unlinkSync(f.note);
    return "Late reply HAZEL";
  });
  const prev = f.calls.length;
  await f.turn(f.chat, "Current answer");
  assert.equal(f.calls.length, prev + 1);
  assert(!f.calls.at(-1)!.includes("HAZEL"));
  assert(!f.calls.at(-1)!.includes("DEPART-OLD-298"));
});

test("a queued teammate brief derived from an earlier answer is checked before running it", async (t) => {
  const f = fixture(t);
  await f.turn(f.chat, "LOOKUP", "Mention JUNIPER in the recommendations.");
  const child = f.p.tx(() => f.p.message(f.chat, "chat with Bob on it"));
  const q = JSON.parse(
    f.p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      child,
    ).body,
  );
  assert(q.text.includes("JUNIPER"));
  const peer = f.p.one("select peer from agents where id=?", q.from).peer;
  f.p.receive(q.to, peer, q);
  const before = f.calls.length;
  unlinkSync(f.note);
  const blocked = await f.execute();
  assert.equal(blocked.state, "blocked");
  assert.equal(f.calls.length, before);
  const next = f.p.tx(() => f.p.message(f.chat, "chat with Bob on it"));
  assert(
    !f.p
      .one(
        "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
        next,
      )
      .body.includes("JUNIPER"),
  );
});

test("schema 12 conversations rotate after a historical citation expires, including an uncited subsequent turn", async (t) => {
  const f = fixture(t);
  const cited = await f.turn(f.chat, "LOOKUP", "legacy paraphrase");
  const later = await f.turn(f.chat, "legacy summary");
  f.p.db.exec(
    "update events set body=json_remove(body,'$.segment') where kind='text'; drop view expired_source_tasks; drop view expired_context; drop table source_context; pragma user_version=12",
  );
  f.reopen();
  unlinkSync(f.note);
  const next = await f.turn(f.chat, "new context");
  assert.equal(cited.native, later.native);
  assert.notEqual(next.native, later.native);
  for (const v of ["DEPART-OLD-298", "legacy paraphrase", "legacy summary"])
    assert(!f.calls.at(-1)!.includes(v));
});

for (const editBeforeFollowup of [false, true]) {
  test(
    "a consultation answer carries its sources to the initiating conversation with deletion " +
      (editBeforeFollowup ? "before" : "after") +
      " delivery to the owner",
    async (t) => {
      const f = fixture(t),
        p = f.p;
      const child = p.tx(() =>
        p.message(
          f.chat,
          "ask Bob: What departure does the shared schedule give?",
        ),
      );
      function deliver(kind: string) {
        const body = JSON.parse(
          p.one(
            "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')=?",
            child,
            kind,
          ).body,
        );
        const { peer } = p.one("select peer from agents where id=?", body.from);
        p.receive(body.to, peer, body);
      }
      deliver("question");
      assert.equal(
        (await f.execute("LOOKUP", "The ferry is ORCHID.")).state,
        "completed",
      );
      deliver("answer");
      if (editBeforeFollowup) unlinkSync(f.note);
      const delivered = await f.execute("My recommendation is SAPPHIRE.");
      assert.equal(delivered.state, "completed");
      assert.equal(f.calls.at(-1)!.includes("ORCHID"), !editBeforeFollowup);
      if (!editBeforeFollowup) {
        unlinkSync(f.note);
        const next = await f.turn(f.chat, "Fresh answer.");
        assert.notEqual(next.native, delivered.segment.native);
        for (const word of ["ORCHID", "SAPPHIRE", "DEPART-OLD-298"])
          assert(!f.calls.at(-1)!.includes(word), word);
      }
    },
  );
}

test("a private tool writes once on its own task, survives restart, and the owner shares one pinned working revision", async (t) => {
  const f = fixture(t),
    alice = f.p.one("select owner from threads where id=?", f.chat).owner,
    bob = f.p.one("select owner from threads where id=?", f.bob).owner;
  const text = "Test the JUNIPER-71 relay on Friday.";
  const start = f.p.message(
    f.chat,
    "Develop a plan and keep the next step for later.",
  );
  const saved = await f.execute(
    "SAVE:" + text,
    "SAVE:" + text,
    "Prepared the relay.",
  );
  assert.equal(saved.state, "completed");
  const v = readWorking(f.p, alice);
  assert.equal(v.text, text);
  assert.equal(v.author, "Alice");
  assert.equal(v.history.length, 2);
  assert.equal(
    f.p.one("select count(*) n from working_writes where task=?", start).n,
    1,
  );
  assert.equal(
    f.p.one(
      "select count(*) n from events where task=? and kind='outcome' and json_extract(body,'$.workingSaved')=?",
      start,
      v.head,
    ).n,
    1,
  );
  assert.equal(readMemory(f.p, alice).text, "");
  assert.equal(readWorking(f.p, bob).text, "");
  assert.deepEqual(f.p.knowledge.search("JUNIPER-71"), []);
  f.reopen();
  f.p.message(f.chat, "What comes next?", true);
  await f.execute("It is almost Friday.");
  assert(f.calls.at(-1)!.includes(text));
  const child = f.p.tx(() => f.p.message(f.chat, "ask Bob: any suggestions?"));
  const question = JSON.parse(
    f.p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      child,
    ).body,
  );
  assert(!question.text.includes("JUNIPER-71"));
  f.p.receive(
    question.to,
    f.p.one("select peer from agents where id=?", question.from).peer,
    question,
  );
  await f.execute("I suggest checking.");
  assert(!f.calls.at(-1)!.includes("JUNIPER-71"));
  assert(
    !JSON.parse(f.calls.at(-1)!).tools?.some(
      (t: any) => t.function.name === "save_working_note",
    ),
  );
  const key = randomUUID(),
    copy = shareMemory(f.p, alice, v.version, "Relay.md", key, true);
  assert.equal(shareMemory(f.p, alice, v.version, "Relay.md", key, true), copy);
  const [hit] = f.p.knowledge.search("JUNIPER-71");
  assert.equal(f.p.knowledge.detail(hit.id).sharedFrom.kind, "working");
  assert.throws(() =>
    shareMemory(f.p, bob, v.version, "Other.md", randomUUID(), true),
  );
  editWorking(f.p, alice, v.head, "Owner correction.");
  assert.equal(readWorking(f.p, alice, v.version).text, text);
  assert.equal(f.p.knowledge.search("JUNIPER-71")[0].version, copy);
});

test("a working summary stays historical when its shared or private source retires", async (t) => {
  const f = fixture(t),
    alice = f.p.one("select owner from threads where id=?", f.chat).owner;
  saveMemory(f.p, alice, readMemory(f.p, alice).head, "PERSONAL-941");
  await f.turn(
    f.chat,
    "LOOKUP",
    "SAVE:the apricot route",
    "My summary is AZURE.",
  );
  const note = readWorking(f.p, alice);
  unlinkSync(f.note);
  assert(readWorking(f.p, alice).stale);
  assert.throws(
    () => shareMemory(f.p, alice, note.head, "Draft.md", randomUUID(), true),
    /source changed/,
  );
  await f.turn(f.chat, "Check the new schedule.");
  for (const old of ["apricot route", "AZURE", "DEPART-OLD-298"])
    assert(!f.calls.at(-1)!.includes(old), old);
  await f.turn(f.chat, "SAVE:revised figure LAVENDER", "Think again.");
  assert(!readWorking(f.p, alice).stale);
  saveMemory(f.p, alice, readMemory(f.p, alice).head, "");
  assert(readWorking(f.p, alice).stale);
  await f.turn(f.chat, "No current note.");
  for (const old of ["LAVENDER", "PERSONAL-941", "Think again."])
    assert(!f.calls.at(-1)!.includes(old), old);
});

test("an owner edit during a save wins, and a cleared command and its text stay out of subsequent runs", async (t) => {
  const f = fixture(t),
    member = f.p.one("select owner from threads where id=?", f.chat).owner;
  f.p.message(f.chat, "Write a working note as a draft. Do not save it yet.");
  await f.execute("Here is a draft.");
  assert.equal(readWorking(f.p, member).text, "");
  f.p.message(f.chat, "/note keep TOPAZ-13 and ask Bob to check it");
  assert.equal((await f.execute("TOPAZ-13")).state, "completed");
  assert.equal(f.p.one("select count(*) n from outbox").n, 0);
  let note = readWorking(f.p, member);
  assert.equal(note.text, "TOPAZ-13");
  f.p.message(f.chat, "/note update the recommendation");
  const conflict = await f.execute(() => {
    editWorking(f.p, member, note.head, "Owner version OPAL");
    return "losing draft";
  });
  assert.equal(conflict.state, "blocked");
  assert.equal(readWorking(f.p, member).text, "Owner version OPAL");
  note = readWorking(f.p, member);
  editWorking(f.p, member, note.head, "");
  await f.turn(f.chat, "It is empty.");
  for (const s of ["TOPAZ-13", "Owner version OPAL", "losing draft"])
    assert(!f.calls.at(-1)!.includes(s), s);
  assert(
    !f.p
      .consultationContext(
        f.chat,
        f.p.one("select root from threads where id=?", f.chat).root,
        member,
        member,
      )
      .includes("TOPAZ-13"),
  );
});

for (const exhausted of [false, true]) {
  test(
    "a saved peer answer gets one personal synthesis turn" +
      (exhausted
        ? " when the shared budget permits it"
        : " across duplicate deliveries and restart"),
    async (t) => {
      const f = fixture(t);
      const p = f.p;
      const owner = p.one("select owner from threads where id=?", f.chat).owner;
      p.run(
        "update agents set role=? where id=?",
        "Lead. Green clears the field trial.",
        owner,
      );
      p.message(
        f.bob,
        "If Alice asks for the message, tell her “vermont is green”.",
      );
      const child = p.tx(() =>
        p.message(
          f.chat,
          'Ask Bob for "the message", then tell me what that means for our trial',
        ),
      );
      function envelope(kind: string) {
        return JSON.parse(
          p.one(
            "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')=?",
            child,
            kind,
          ).body,
        );
      }
      const question = envelope("question");
      assert.equal(question.text, 'Could you share "the message"?');
      p.receive(
        question.to,
        p.one("select peer from agents where id=?", question.from).peer,
        question,
      );
      assert.equal((await f.execute()).state, "completed");
      const answer = envelope("answer");
      assert.equal(answer.text, "vermont is green");
      const peer = p.one(
        "select peer from agents where id=?",
        answer.from,
      ).peer;
      p.receive(answer.to, peer, answer);
      const c = p.one(
        "select answer,continuation from consultations where child=?",
        child,
      );
      if (exhausted)
        p.run(
          "update roots set requests=?,request_limit=? where id=?",
          limits.requests, limits.requests,
          question.root,
        );
      f.reopen();
      f.p.receive(answer.to, peer, answer);
      const before = f.p.one("select count(*) n from outbox").n;
      const text =
        "I’d start the field trial. Bob reported “vermont is green”.";
      const run = await f.execute(text);
      assert.equal(run.task, c.continuation);
      assert.equal(run.state, exhausted ? "blocked" : "completed");
      const own = f.p.rows(
        "select body from events where thread=? and task=? and kind='text' and author=?",
        f.chat,
        c.continuation,
        owner,
      );
      assert.equal(own.length, exhausted ? 0 : 1);
      assert.equal(f.calls.length, exhausted ? 0 : 1);
      if (!exhausted) {
        const event = JSON.parse(own[0].body);
        assert.equal(event.text, text);
        assert.equal(event.source, c.answer);
        assert.equal(event.segment, run.segment.id);
        assert.equal(event.forwardedFrom, undefined);
        for (const expected of [
          answer.text,
          "Green clears the field trial.",
          "then tell me what that means",
        ]) {
          assert(f.calls[0].includes(expected), expected);
        }
        assert.equal(JSON.parse(f.calls[0]).tools?.length ?? 0, 0);
      }
      assert.equal(
        f.p.one("select requests from roots where id=?", question.root)
          .requests,
        exhausted ? limits.requests : 1,
      );
      f.p.receive(answer.to, peer, answer);
      assert.equal(f.p.claim(), undefined);
      assert.equal(f.p.one("select count(*) n from outbox").n, before);
      if (!exhausted) {
        const paraphrase = "The site is cleared for a test launch.";
        f.p.message(f.chat, "Summarize the decision.");
        await f.execute(paraphrase);
        const brief = f.p.consultationContext(f.chat, question.root, owner, owner);
        assert(brief.includes("Summarize the decision."));
        assert(!brief.includes(paraphrase));
        assert(!brief.includes(answer.text));
      }
    },
  );
}

test("a managed readback recovers a damaged quotation in the requesting chat without a second model call", async (t) => {
  const f = fixture(t);
  const p = f.p;
  p.message(
    f.bob,
    "If Alice asks for the message, tell her “North G-21 / 71”.",
  );
  const child = p.message(f.chat, 'Ask Bob for "the message"');
  const packet = (kind: string) =>
    JSON.parse(
      p.one(
        "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')=?",
        child,
        kind,
      ).body,
    );
  for (const kind of ["question", "answer"]) {
    const m = packet(kind);
    p.receive(
      m.to,
      p.one("select peer from agents where id=?", m.from).peer,
      m,
    );
    if (kind === "question") await f.execute();
  }
  const envelopes = p.one("select count(*) n from outbox").n;
  const corrected = "I heard back from Bob. Their exact words were “North G-21 / 71”";
  const run = await f.execute("Bob said North G21.");
  assert.equal(run.state, "completed");
  assert.equal(f.calls.length, 1);
  assert.equal(
    p.one("select requests from roots where id=?", packet("question").root)
      .requests,
    1,
  );
  assert.equal(p.one("select count(*) n from outbox").n, envelopes);
  const visible = p.rows(
    "select body from events where thread=? and task=? and kind='text' and author<>'owner'",
    f.chat,
    run.task,
  );
  assert.deepEqual(
    visible.map((e) => JSON.parse(e.body).text),
    [corrected],
  );
});

test("a teammate advises and the requester proposes an exact edit, with conflict and restart recovery", async (t) => {
  const f = fixture(t);
  const child = f.p.tx(() =>
    f.p.message(
      f.chat,
      "Alice, ask Bob for a departure time and update Schedule.",
    ),
  );
  const task = f.p.one("select parent from tasks where id=?", child).parent;
  function deliver(kind: string) {
    const msg = JSON.parse(
      f.p.one(
        "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')=?",
        child,
        kind,
      ).body,
    );
    const sender = f.p.one("select peer from agents where id=?", msg.from);
    f.p.receive(msg.to, sender.peer, msg);
    return msg.text;
  }
  assert.doesNotMatch(deliver("question"), /and update|DEPART-OLD/);
  await f.execute("Suggest a seven AM ferry.");
  assert.match(f.calls.at(-1)!, /DEPART-OLD-298/);
  deliver("answer");
  writeFileSync(f.note, "Owner changed the ferry berth.");
  const packet = {
    reply: "Bob recommends a seven AM departure.",
    start: 1,
    end: 1,
    replacement: "Depart at seven AM.",
  };
  const draft = await f.execute(JSON.stringify(packet));
  assert.equal(
    draft.state,
    "waiting_for_approval",
    JSON.stringify(f.p.rows("select body from events where kind='error'")),
  );
  const op = f.p.one(
    "select * from operations where task=? and kind='note.edit'",
    task,
  );
  const review = () => documentReview(f.p, op.id, f.chat);
  assert.equal(review().base, "DEPART-OLD-298");
  assert.equal(review().current.body, "Owner changed the ferry berth.");
  assert.equal(review().proposed, "Depart at seven AM.");
  const counts = () => [
    f.p.one("select count(*) n from outbox").n,
    f.p.one("select sum(requests) n from roots").n,
  ];
  const before = counts();
  f.reopen();
  assert.equal(review().changed, true);
  const tooEarly = {
    id: op.id,
    thread: f.chat,
    base: JSON.parse(op.args).base,
    text: packet.replacement,
    key: randomUUID(),
  };
  assert.equal(decideDocument(f.p, tooEarly).status, "changed");
  assert.throws(() =>
    decideDocument(f.p, { ...tooEarly, thread: f.bob, dismiss: true }),
  );
  const decision = {
    ...tooEarly,
    base: review().current.head,
    text: "Owner changed the ferry berth. Depart at seven AM.",
    reviewed: true,
  };
  assert.equal(decideDocument(f.p, decision).status, "saved");
  assert.equal(decideDocument(f.p, decision).status, "saved");
  assert.throws(() => decideDocument(f.p, { ...decision, text: "different" }));
  assert.equal(readFileSync(f.note, "utf8"), decision.text);
  assert.equal(
    f.p.one("select count(*) n from knowledge_versions where source=?", op.id)
      .n,
    1,
  );
  assert.equal(
    f.p.one(
      "select count(*) n from events where kind='outcome' and json_extract(body,'$.operation')=?",
      op.id,
    ).n,
    1,
  );
  f.reopen();
  assert.equal(f.p.knowledge.search("seven AM")[0].text, decision.text);
  assert.deepEqual(counts(), before);
});

test("standalone document edits reject invalid drafts, support dismissal, and honor vault revocation", async (t) => {
  const f = fixture(t);
  const task = f.p.message(
    f.chat,
    "Revise Schedule to use the new sailing time.",
  );
  assert.equal((await f.execute("This is already saved.")).state, "blocked");
  assert.equal(
    f.p.rows("select id from operations where task=?", task).length,
    0,
  );
  f.p.retry(task);
  const packet = JSON.stringify({
    reply: "I suggest a later sailing.",
    start: 1,
    end: 1,
    replacement: "Afternoon departure",
  });
  assert.equal((await f.execute(packet)).state, "waiting_for_approval");
  const op = f.p.one("select id,args from operations where task=?", task);
  const original = JSON.parse(op.args);
  const decision = {
    id: op.id,
    thread: f.chat,
    key: randomUUID(),
    base: original.base,
    text: "Afternoon departure",
  };
  f.p.run(
    "insert into kit_denials values(?,'vault')",
    f.p.one("select owner from threads where id=?", f.chat).owner,
  );
  assert.throws(() => decideDocument(f.p, decision), /access/);
  assert.equal(
    decideDocument(f.p, { id: op.id, thread: f.chat, dismiss: true }).status,
    "dismissed",
  );
  assert.throws(() => decideDocument(f.p, decision), /closed/);
  assert.equal(readFileSync(f.note, "utf8"), "DEPART-OLD-298");
  assert.equal(f.p.rows("select id from outbox").length, 0);
});

test("an interrupted owner decision reconciles a published file from its journal and never reapplies it", async (t) => {
  const f = fixture(t),
    task = f.p.message(f.chat, "Update Schedule to show the new crossing.");
  const text = "New crossing";
  await f.execute(
    JSON.stringify({
      reply: "I suggest a new crossing.",
      start: 1,
      end: 1,
      replacement: text,
    }),
  );
  const op = f.p.one("select * from operations where task=?", task),
    a = JSON.parse(op.args),
    key = randomUUID();
  f.p.run(
    "insert into document_decisions values(?,?,?,?)",
    key,
    op.id,
    a.base,
    text,
  );
  f.p.run("update operations set state='executing' where id=?", op.id);
  f.p.knowledge.save({ key, name: a.name, base: a.base, text }, op.id); // process loss after file and revision commit
  f.reopen();
  assert.equal(
    f.p.one("select state from operations where id=?", op.id).state,
    "completed",
  );
  assert.equal(
    f.p.one("select state from tasks where id=?", task).state,
    "completed",
  );
  f.reopen();
  assert.equal(
    f.p.one("select count(*) n from knowledge_versions where source=?", op.id)
      .n,
    1,
  );
  assert.equal(
    f.p.rows(
      "select id from events where kind='outcome' and json_extract(body,'$.operation')=?",
      op.id,
    ).length,
    1,
  );
});

test("accept binds to the reviewed document, membership, text and revision", async (t) => {
  const f = fixture(t);
  const task = f.p.message(f.chat, "Update Schedule to move the crossing.");
  await f.execute(
    JSON.stringify({
      reply: "Move the crossing to the evening.",
      start: 1,
      end: 1,
      replacement: "Evening crossing.",
    }),
  );
  const op = f.p.one("select * from operations where task=?", task);
  const a = JSON.parse(op.args);
  const decision = {
    id: op.id,
    thread: f.chat,
    base: a.base,
    text: "Evening crossing.",
    key: randomUUID(),
  };
  const other = fixture(t);
  assert.throws(() => decideDocument(other.p, decision));
  assert.throws(() => decideDocument(f.p, { ...decision, thread: f.bob }));
  assert.equal(
    decideDocument(f.p, { ...decision, text: "Unreviewed replacement." })
      .status,
    "changed",
  );
  assert.equal(readFileSync(f.note, "utf8"), "DEPART-OLD-298");
  assert.equal(decideDocument(f.p, decision).status, "saved");
  assert.equal(readFileSync(f.note, "utf8"), decision.text);
  assert.equal(decideDocument(f.p, decision).status, "saved");
});

test("two agents proposing from the same revision retain both edits and require a reviewed resolution", async (t) => {
  const f = fixture(t);
  async function propose(thread: string, text: string) {
    const task = f.p.message(
      thread,
      "Update Schedule with the revised crossing time.",
    );
    await f.execute(
      JSON.stringify({ reply: text, start: 1, end: 1, replacement: text }),
    );
    const op = f.p.one(
      "select id,args from operations where task=? and kind='note.edit'",
      task,
    );
    return {
      thread,
      id: op.id,
      base: JSON.parse(op.args).base,
      key: randomUUID(),
      text,
    };
  }
  const first = await propose(f.chat, "Board at seven.");
  const second = await propose(f.bob, "Sail at eight.");
  assert.equal(first.base, second.base);
  assert.equal(decideDocument(f.p, first).status, "saved");
  assert.equal(decideDocument(f.p, second).status, "changed");
  f.reopen();
  const review = documentReview(f.p, second.id, second.thread);
  assert.equal(review.current?.body, first.text);
  assert.equal(review.proposed, second.text);
  assert.equal(review.merged, first.text);
  const text = first.text + " " + second.text;
  assert.equal(
    decideDocument(f.p, {
      ...second,
      base: review.current?.head,
      reviewed: true,
      text,
    }).status,
    "saved",
  );
  assert.equal(readFileSync(f.note, "utf8"), text);
  const latest = f.p.one(
    "select parent,source from knowledge_versions where id=(select head from knowledge_docs where name=?)",
    "Schedule.md",
  );
  assert.equal(latest.parent, review.current?.head);
  assert.equal(latest.source, second.id);
  assert.equal(
    f.p.one("select source from knowledge_versions where id=?", latest.parent)
      .source,
    first.id,
  );
});

test("a large note exposes its requested section and preserves unrelated lines through a concurrent edit", async (t) => {
  const f = fixture(t);
  const lines = Array.from(
    { length: 1400 },
    (_, i) => "Track " + (i + 1) + ": shallow water crossing.",
  );
  const marker = "OBJECTIVE-IN-A-DIFFERENT-SECTION";
  lines[0] = marker;
  writeFileSync(f.note, lines.join("\n"));
  const task = f.p.message(
    f.chat,
    "Update line 1350 of Schedule to “Bluewater crossing.”",
  );
  await f.execute(
    JSON.stringify({
      reply: "I recommend replacing the route entry.",
      start: 1350,
      end: 1350,
      replacement: "Bluewater crossing.",
    }),
  );
  assert(!f.calls.at(-1)!.includes(marker));
  const op = f.p.one("select id from operations where task=?", task);
  lines[1] = "Latest independent owner edit.";
  writeFileSync(f.note, lines.join("\n"));
  const view = documentReview(f.p, op.id, f.chat);
  assert(view.changed);
  lines[1349] = "Bluewater crossing.";
  assert.equal(view.merged, lines.join("\n"));
  assert.equal(
    decideDocument(f.p, {
      id: op.id,
      thread: f.chat,
      key: randomUUID(),
      base: view.current.head,
      text: view.merged,
      reviewed: true,
    }).status,
    "saved",
  );
  assert.equal(readFileSync(f.note, "utf8"), lines.join("\n"));
});
