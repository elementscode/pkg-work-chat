import { ForbiddenError, NotFoundError, ValidationError, test, assert, equal, throws, db } from "@elements/app";
import { openChat } from "./chat";
import { recordMessage } from "./messages";
import { ChatMessage, Subject } from "./models";
import { chatUsers, keepViewing, markRead, sendTyping } from "./rpc";
import { follow } from "./unread";
import { ADA, setUp, viewOf, writeViewer } from "./test-data";

/* The ids and the listener ids in this file are in no other test file.
   Each id has letters, so the id in capitals is another text. */
const SUBJECT: Subject = { kind: "deal", id: "abcdef21-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };

/* Another person, who wrote the subject's message and is viewing it. */
const PERSON_ID = "abcdef22-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const MESSAGE_ID = "abcdef23-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/* The listener of the other person's page, and of the current user's. */
const THEIR_PAGE = "idsTheirPage";

const MY_PAGE = "idsMyPage";

const BODY = "Ids, written by another person.";

/* A value that is not the text of an id and that code which converts it to
   text reads as the id: each with its name. */
function shapesOf(id: string): Record<string, unknown> {
  return {
    "an array that holds the id": [id],
    "an object whose toString returns the id": { toString: () => id },
    "a number": 12345,
    "the id with spaces around it": ` ${id} `,
    "the id in capitals": id.toUpperCase(),
  };
}

/* A subject the current user follows, with one unread message another
   person wrote and that person's page viewing it. */
function ground(): void {
  follow(SUBJECT, ADA.id);
  recordMessage({ id: MESSAGE_ID, subject: SUBJECT, userId: PERSON_ID, body: BODY });
  writeViewer(THEIR_PAGE, SUBJECT, PERSON_ID, "60 seconds");
}

/* Every row the package holds about the subject, as lines. */
function stored(): string[] {
  const messages = db.query<{ line: string }>`
    select
      'message ' || id::text || ' | ' || userId::text || ' | ' || body || ' | ' ||
        (deletedAt is null)::text || ' | ' || (editedAt is null)::text as line
    from workChat.messages
    where subjectId = ${SUBJECT.id}
    order by id
  `.all();

  const mentions = db.query<{ line: string }>`
    select 'mention ' || n.messageId::text || ' | ' || n.userId::text as line
    from workChat.mentions n
    join workChat.messages m on m.id = n.messageId
    where m.subjectId = ${SUBJECT.id}
    order by n.userId
  `.all();

  const followers = db.query<{ line: string }>`
    select 'follower ' || userId::text || ' | ' || unread::text || ' | ' || unreadMentions::text as line
    from workChat.followers
    where subjectId = ${SUBJECT.id}
    order by userId
  `.all();

  // A page that wrote its row again has a row written now.
  const viewers = db.query<{ line: string }>`
    select
      'viewer ' || listenerId || ' | ' || userId::text || ' | ' ||
        (updatedAt < now() - interval '30 seconds')::text as line
    from workChat.viewers
    where subjectId = ${SUBJECT.id}
    order by listenerId
  `.all();

  return [...messages, ...mentions, ...followers, ...viewers].map((row) => row.line);
}

/* The stored message as a page holds it. */
function message(): ChatMessage {
  return {
    id: MESSAGE_ID,
    createdAt: new Date(),
    subjectKind: SUBJECT.kind,
    subjectId: SUBJECT.id,
    userId: PERSON_ID,
    body: BODY,
    editedAt: null,
    deletedAt: null,
  };
}

interface EntryPoint {
  /** The real id the argument is tested with. */
  id: string;

  /** The call, with a value sent in place of the id. */
  call: (sent: any) => unknown;

  /**
   * A column the view was opened on. The view compares it with its own
   * value first, so a value whose text differs is refused by the view, and
   * a value whose text is the id reaches the package's check.
   */
  ofView?: boolean;

  /** The id is not a UUID: upper and lower case are two ids. */
  anyCase?: boolean;
}

/*
 * Every argument of an @rpc function, of openChat and of a write of the
 * live messages that names a row, with the real id it is tested with and a
 * call that sends a value in its place. The other ids of each call are
 * real, so only the one value is wrong. The inbox's load and watchUnread
 * take no id.
 */
function entryPoints(): Record<string, EntryPoint> {
  return {
    "openChat subject.id": { id: SUBJECT.id, call: (sent) => openChat({ kind: SUBJECT.kind, id: sent }) },
    "markRead subject.id": { id: SUBJECT.id, call: (sent) => markRead({ kind: SUBJECT.kind, id: sent }) },
    "sendTyping subject.id": { id: SUBJECT.id, call: (sent) => sendTyping({ kind: SUBJECT.kind, id: sent }) },
    "keepViewing subject.id": {
      id: SUBJECT.id,
      call: (sent) => keepViewing({ kind: SUBJECT.kind, id: sent }, MY_PAGE),
    },
    "keepViewing listenerId": { id: THEIR_PAGE, anyCase: true, call: (sent) => keepViewing(SUBJECT, sent) },
    "chatUsers subject.id": {
      id: SUBJECT.id,
      call: (sent) => chatUsers({ kind: SUBJECT.kind, id: sent }, [PERSON_ID]),
    },
    "chatUsers an id of the list": { id: PERSON_ID, call: (sent) => chatUsers(SUBJECT, [ADA.id, sent]) },
    "send a message, subjectId": {
      id: SUBJECT.id,
      ofView: true,
      call: (sent) => viewOf(SUBJECT).insert({ body: "Ids, new.", subjectId: sent }),
    },
    "send a message, id": {
      id: MESSAGE_ID,
      call: (sent) => viewOf(SUBJECT).insert({ id: sent, body: "Ids, new." }),
    },
    "edit a message, subjectId": {
      id: SUBJECT.id,
      ofView: true,
      call: (sent) => viewOf(SUBJECT).update({ ...message(), subjectId: sent, body: "Ids, changed." }),
    },
    "edit a message, id": {
      id: MESSAGE_ID,
      call: (sent) => viewOf(SUBJECT).update({ ...message(), id: sent, body: "Ids, changed." }),
    },
    "delete a message, subjectId": {
      id: SUBJECT.id,
      ofView: true,
      call: (sent) => viewOf(SUBJECT).update({ ...message(), subjectId: sent, body: "", deletedAt: new Date() }),
    },
    "delete a message, id": {
      id: MESSAGE_ID,
      call: (sent) => viewOf(SUBJECT).update({ ...message(), id: sent, body: "", deletedAt: new Date() }),
    },
  };
}

/* The lines of the rows ground() writes. */
const GROUND = [
  `message ${MESSAGE_ID} | ${PERSON_ID} | ${BODY} | true | true`,
  `follower ${ADA.id} | 1 | 0`,
  `follower ${PERSON_ID} | 0 | 0`,
  `viewer ${THEIR_PAGE} | ${PERSON_ID} | true`,
];

test("ids", () => {
  test("a value that is not the text of an id is refused by every function a browser reaches before the hook is asked, and nothing is written", () => {
    let asked = 0;

    setUp({
      authorize: () => {
        asked++;

        return true;
      },
    });

    ground();

    const before = stored();

    equal(before, GROUND);

    for (const [name, entry] of Object.entries(entryPoints())) {
      for (const [shape, sent] of Object.entries(shapesOf(entry.id))) {
        // A listener id in capitals is the id of another page.
        if (entry.anyCase && shape === "the id in capitals") {
          continue;
        }

        const err = throws(() => entry.call(sent));

        assert(
          entry.ofView ? err instanceof Error : err instanceof NotFoundError || err instanceof ValidationError,
          `${name} sent ${shape} threw ${err}`,
        );

        equal([name, shape, asked], [name, shape, 0]);
        equal([name, shape, stored()], [name, shape, before]);
      }
    }
  });

  test("a value whose text is the subject's id passes the view's own comparison and is refused by the package", () => {
    let asked = 0;

    setUp({
      authorize: () => {
        asked++;

        return true;
      },
    });

    ground();

    const entries = entryPoints();

    for (const name of ["send a message, subjectId", "edit a message, subjectId", "delete a message, subjectId"]) {
      const err = throws(() => entries[name].call([SUBJECT.id]));

      assert(err instanceof ValidationError, `${name} threw ${err}`);
    }

    equal(asked, 0);
    equal(stored(), GROUND);
  });

  test("the real id is taken by every one of them: the hook is asked, and refuses", () => {
    let asked = 0;

    setUp({
      authorize: () => {
        asked++;

        return false;
      },
    });

    ground();

    for (const [name, entry] of Object.entries(entryPoints())) {
      const was = asked;
      const err = throws(() => entry.call(entry.id));

      assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      equal([name, asked], [name, was + 1]);
    }

    equal(stored(), GROUND);
  });

  test("the hook is asked about the subject that is then opened, read and written to", () => {
    const about: (Subject | null)[] = [];

    setUp({
      authorize: (action, subject) => {
        about.push(subject);

        return true;
      },
    });

    ground();

    openChat(SUBJECT);
    markRead(SUBJECT);
    keepViewing(SUBJECT, MY_PAGE);
    chatUsers(SUBJECT, [PERSON_ID]);

    // openChat also asks whether the person may post and may moderate.
    equal(about, [SUBJECT, SUBJECT, SUBJECT, SUBJECT, SUBJECT, SUBJECT]);

    equal(stored(), [
      GROUND[0],
      `follower ${ADA.id} | 0 | 0`,
      GROUND[2],
      `viewer ${MY_PAGE} | ${ADA.id} | false`,
      GROUND[3],
    ]);
  });
});
