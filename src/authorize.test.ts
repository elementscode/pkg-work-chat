import { AuthError, ForbiddenError, NotFoundError, test, assert, equal, throws, db } from "@elements/app";
import { readFileSync, readdirSync } from "#fs";
import { openChat } from "./chat";
import { configure } from "./configure";
import { recordMessage } from "./messages";
import { ChatMessage, Subject, WorkChatAction } from "./models";
import inboxLoad from "./pages/inbox";
import { chatUsers, keepViewing, markRead, sendTyping } from "./rpc";
import { follow, watchUnread } from "./unread";
import { ADA, BEN, RESPONSE, allowOnly, as, refuses, request, setUp, stored, subject, viewOf } from "./test-data";

const ACTIONS = [WorkChatAction.Read, WorkChatAction.Post, WorkChatAction.Moderate];

type Calls = Record<string, () => unknown>;

/* The rows the guarded functions act on: a message Ada wrote and one Ben
   wrote, stored with the function that checks no access. */
function rows() {
  const deal = subject();
  const adas = recordMessage({ subject: deal, userId: ADA.id, body: "Ada wrote this." });
  const bens = recordMessage({ subject: deal, userId: BEN.id, body: "Ben wrote this." });

  return { deal, adas, bens };
}

type Rows = ReturnType<typeof rows>;

/* What the tables hold, so a refused write that still wrote is seen. */
function held(deal: Subject): unknown {
  return db.query`
    select
      (select count(*)::int from workChat.messages where subjectId = ${deal.id}) as messages,
      (select count(*)::int from workChat.messages where subjectId = ${deal.id} and deletedAt is not null) as deleted,
      (select max(updatedAt) from workChat.messages where subjectId = ${deal.id}) as changedAt,
      (select max(updatedAt) from workChat.followers where subjectId = ${deal.id}) as readAt
  `.firstOrThrow();
}

function deleted(message: ChatMessage): ChatMessage {
  return { ...message, body: "", deletedAt: new Date() };
}

/* Every function a browser can reach, under the action it asks the
   authorize hook for. Ada is the current user. Deleting Ben's message asks
   for Post and then for Moderate, so it is under Moderate. */
function guarded(made: Rows): Record<WorkChatAction, Calls> {
  return {
    [WorkChatAction.Read]: {
      openChat: () => openChat(made.deal),
      markRead: () => markRead(made.deal),
      chatUsers: () => chatUsers(made.deal, [BEN.id]),
      keepViewing: () => keepViewing(made.deal, "page-1"),
      watchUnread: () => watchUnread(),
      "inbox load": () => inboxLoad(request(), RESPONSE),
    },

    [WorkChatAction.Post]: {
      "send a message": () => viewOf(made.deal).insert({ body: "New." }),
      "edit a message": () => viewOf(made.deal).update({ ...made.adas, body: "Changed." }),
      "delete one's own message": () => viewOf(made.deal).update(deleted(made.adas)),
      sendTyping: () => sendTyping(made.deal),
    },

    [WorkChatAction.Moderate]: {
      "delete another person's message": () => viewOf(made.deal).update(deleted(made.bens)),
    },
  };
}

/* Checks that a hook which refuses one action refuses every function of
   that action, with nothing written, and no function of another action. */
async function refusesOnly(refused: WorkChatAction): Promise<void> {
  allowOnly(ACTIONS.filter((action) => action !== refused));

  const made = rows();
  const before = held(made.deal);

  for (const [name, call] of Object.entries(guarded(made)[refused])) {
    const err = refuses(call, ForbiddenError);

    assert(err instanceof ForbiddenError, `${name} threw ${err}`);
  }

  equal(held(made.deal), before);

  for (const action of ACTIONS) {
    // Deleting another person's message asks for Post before Moderate, so
    // it is not among what a hook that refuses Post still allows.
    const needsRefused = refused === WorkChatAction.Post && action === WorkChatAction.Moderate;

    if (action !== refused && !needsRefused) {
      for (const call of Object.values(guarded(rows())[action])) {
        await call();
      }
    }
  }
}

/* The names of the `@rpc` functions in the package's source and of its page
   folders, read from the files, so a function added later and left out of
   guarded() fails the test that compares the two. */
function browserReachable(): string[] {
  const src = `${process.cwd()}/src`;
  const names: string[] = [];

  for (const file of readdirSync(src)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) {
      continue;
    }

    const text = readFileSync(`${src}/${file}`, "utf8");

    for (const found of text.matchAll(/@rpc\b[^/]*\*\/\s*export (?:async )?function (\w+)/g)) {
      names.push(found[1]);
    }
  }

  for (const folder of readdirSync(`${src}/pages`)) {
    names.push(`${folder} load`);
  }

  return names.sort();
}

test("authorize", () => {
  test("guarded() names every @rpc function, every page, and each write of the live messages", () => {
    setUp();

    const named = Object.values(guarded(rows())).flatMap((calls) => Object.keys(calls)).sort();

    equal(named, [
      ...browserReachable(),
      "delete another person's message",
      "delete one's own message",
      "edit a message",
      "openChat",
      "send a message",
      "watchUnread",
    ].sort());
  });

  test("signed out, every function refuses before the hook is asked and writes nothing", () => {
    setUp();

    const made = rows();
    const before = held(made.deal);
    const view = viewOf(made.deal);
    let asked = 0;

    const ask = () => {
      asked += 1;

      return true;
    };

    const nobodies: unknown[] = [null, undefined, "", 0, false];

    for (const nobody of nobodies) {
      configure({}, { currentUserId: (() => nobody) as never, authorize: ask, mentionable: () => [ADA, BEN] });

      const calls: Calls = {
        "a message sent as a person the browser names": () => view.insert({ body: "As Ben.", userId: BEN.id }),
      };

      for (const group of Object.values(guarded(made))) {
        Object.assign(calls, group);
      }

      // The views were opened while Ada was signed in, as a page's are.
      calls["send a message"] = () => view.insert({ body: "New." });
      calls["edit a message"] = () => view.update({ ...made.adas, body: "Changed." });
      calls["delete one's own message"] = () => view.update(deleted(made.adas));
      calls["delete another person's message"] = () => view.update(deleted(made.bens));

      // Nobody is refused with the error of a missing sign-in, a 401.
      for (const [name, call] of Object.entries(calls)) {
        const err = refuses(call, AuthError);

        equal(err.message, new AuthError().message, `${name} for ${String(nobody)}`);
      }
    }

    configure({}, { authorize: ask });
    refuses(() => openChat(made.deal), AuthError);

    equal(asked, 0, "the hook is not asked about nobody");
    equal(held(made.deal), before, "nothing was written");
  });

  test("a hook that refuses Read refuses opening, reading and the inbox, and nothing else", async () => {
    await refusesOnly(WorkChatAction.Read);
  });

  test("a hook that refuses Post refuses sending, editing, deleting and typing, and nothing else", async () => {
    await refusesOnly(WorkChatAction.Post);
  });

  test("a hook that refuses Moderate refuses deleting another person's message, and nothing else", async () => {
    await refusesOnly(WorkChatAction.Moderate);
  });

  test("with no hook every function refuses", () => {
    setUp();

    const made = rows();

    configure({}, { currentUserId: () => ADA.id });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(guarded(made)[action])) {
        const err = refuses(call, ForbiddenError);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }
  });

  test("the hook is given the subject, and null where no one record is named", () => {
    const asked: [WorkChatAction, Subject | null][] = [];

    setUp({
      authorize: (action, about) => {
        asked.push([action, about]);

        return true;
      },
    });

    const deal = subject();

    viewOf(deal).insert({ body: "New." });
    markRead(deal);
    watchUnread();
    inboxLoad(request(), RESPONSE);

    equal(asked, [
      [WorkChatAction.Post, deal],
      [WorkChatAction.Read, deal],
      [WorkChatAction.Read, null],
      [WorkChatAction.Read, null],
    ]);
  });

  test("a hook that allows one subject and refuses another gives nothing of the refused one", () => {
    const open = subject();
    const closed = subject();

    setUp({ authorize: (action, about) => about === null || about.id === open.id });
    recordMessage({ subject: closed, userId: BEN.id, body: "Not for Ada." });
    recordMessage({ subject: open, userId: BEN.id, body: "For Ada." });

    equal(openChat(open).messages.map((message) => message.body), ["For Ada."]);
    refuses(() => openChat(closed), ForbiddenError);
    refuses(() => viewOf(closed).insert({ body: "Let me in." }), ForbiddenError);
    refuses(() => markRead(closed), ForbiddenError);
    refuses(() => chatUsers(closed, [BEN.id]), ForbiddenError);
  });

  test("an async hook that refuses after a wait stops a send before it writes", () => {
    setUp({
      authorize: async () => {
        await new Promise((done) => setTimeout(done, 20));

        return false;
      },
    });

    const deal = subject();

    refuses(() => viewOf(deal).insert({ body: "Never stored." }), ForbiddenError);
    refuses(() => openChat(deal), ForbiddenError);
    equal(db.query`select 1 from workChat.messages where subjectId = ${deal.id}`.empty(), true);
  });

  test("a hook that returns nothing is refused", () => {
    setUp({ authorize: (() => undefined) as unknown as () => boolean });

    refuses(() => openChat(subject()), ForbiddenError);
  });

  test("an async hook that returns true is allowed", () => {
    setUp({ authorize: async () => true });

    equal(openChat(subject()).messages.length, 0);
  });

  test("an async hook that returns false is refused", () => {
    setUp({ authorize: async () => false });

    refuses(() => openChat(subject()), ForbiddenError);
  });

  test("an error the hook throws is thrown on unchanged", () => {
    setUp({
      authorize: () => {
        throw new AuthError();
      },
    });

    refuses(() => openChat(subject()), AuthError);
  });

  test("with nobody signed in every function refuses, whatever authorize says", () => {
    setUp();

    const made = rows();

    as(null);

    refuses(() => openChat(made.deal), AuthError);
    refuses(() => viewOf(made.deal).insert({ body: "From nobody." }), AuthError);
    refuses(() => markRead(made.deal), AuthError);
    refuses(() => watchUnread(), AuthError);
    refuses(() => inboxLoad(request(), RESPONSE), AuthError);
  });

  test("the current user is who the hook names, never what the browser sends", () => {
    setUp();

    const deal = subject();
    const sent = viewOf(deal).insert({ body: "Sent as Ben?", userId: BEN.id });

    equal(stored(sent.id).userId, ADA.id);
  });

  test("a moderator deletes another person's message and cannot edit it", () => {
    setUp();

    const made = rows();
    const view = viewOf(made.deal);

    refuses(() => view.update({ ...made.bens, body: "Ada's words." }), NotFoundError);
    equal(stored(made.bens.id).body, "Ben wrote this.");

    view.update(deleted(made.bens));
    assert(stored(made.bens.id).deletedAt !== null, "the message is deleted");
  });

  test("a refused person gets one answer for an id that names a message and an id that names none", () => {
    setUp();

    // Only the live messages' update takes the id of a row. No @rpc
    // function and no page does, so one added later is looked at here.
    equal(browserReachable(), ["chatUsers", "inbox load", "keepViewing", "markRead", "sendTyping"]);

    const made = rows();
    const elsewhere = recordMessage({ subject: subject(), userId: BEN.id, body: "On another deal." });
    const view = viewOf(made.deal);
    const missing = crypto.randomUUID();

    /* Each write of the update handler: the action a hook refuses, or null
       where the package's own rule decides, the id of a stored message the
       person is refused, the call, and the error a person the hook allows
       everything gets for an id the subject has no message for. */
    const named: { name: string; refused: WorkChatAction | null; stored: string; call: (id: string) => unknown }[] = [
      {
        name: "edit, refused Post",
        refused: WorkChatAction.Post,
        stored: made.adas.id,
        call: (id) => view.update({ ...made.adas, id, body: "Changed." }),
      },
      {
        name: "delete, refused Post",
        refused: WorkChatAction.Post,
        stored: made.adas.id,
        call: (id) => view.update({ ...deleted(made.adas), id }),
      },
      {
        name: "delete another person's message, refused Moderate",
        refused: WorkChatAction.Moderate,
        stored: made.bens.id,
        call: (id) => view.update({ ...deleted(made.bens), id }),
      },
      {
        name: "edit another person's message",
        refused: null,
        stored: made.bens.id,
        call: (id) => view.update({ ...made.bens, id, body: "Ada's words." }),
      },
    ];

    /* What an answer tells a caller: the error's class, status and text. */
    const answer = (call: () => unknown): unknown[] => {
      const err = throws(call) as (Error & { status?: number }) | null;

      return [err?.constructor.name, err?.status, err?.message];
    };

    const before = held(made.deal);

    for (const each of named) {
      allowOnly(ACTIONS.filter((action) => action !== each.refused));

      const stored = answer(() => each.call(each.stored));

      equal(stored[0], each.refused === null ? "NotFoundError" : "ForbiddenError", `${each.name}, an id that names a message`);
      equal(answer(() => each.call(missing)), stored, `${each.name}, an id that names none`);
      equal(answer(() => each.call(elsewhere.id)), stored, `${each.name}, a message of another subject`);
      equal(answer(() => each.call("not an id")), stored, `${each.name}, a text that is no id`);
    }

    equal(held(made.deal), before, "nothing was written");

    // A person the hook allows everything is told the id names no message.
    setUp();

    for (const each of named) {
      refuses(() => each.call(missing), NotFoundError);
      refuses(() => each.call(elsewhere.id), NotFoundError);
    }
  });

  test("the inbox lists only the subjects the app's hook names", () => {
    const shown = subject();
    const hidden = subject();

    setUp({
      subjects: (subjects) => {
        return subjects.filter((each) => each.id === shown.id).map((each) => ({ ...each, title: "Shown deal" }));
      },
    });

    for (const each of [shown, hidden]) {
      follow(each, ADA.id);
      recordMessage({ subject: each, userId: BEN.id, body: "Unread." });
    }

    const mine = inboxLoad(request(), RESPONSE).rows.filter((row) => [shown.id, hidden.id].includes(row.id));

    equal(mine.map((row) => [row.id, row.title, row.lastBy, row.unread]), [[shown.id, "Shown deal", "Ben Ortiz", 1]]);
  });
});
