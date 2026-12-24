import { ForbiddenError, LiveView, Request, Response, assert, db, throws } from "@elements/app";
import { WorkChatHooks, configure } from "./configure";
import { messages } from "./messages";
import { CHAT_PAGE_SIZE, ChatMessage, ChatUser, Subject, WorkChatAction } from "./models";

/* Invented people for the tests. The ids are fixed, so a test can name them. */
export const ADA: ChatUser = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Ada Park", photo: null };

export const BEN: ChatUser = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Ben Ortiz", photo: null };

export const CAM: ChatUser = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: "Cam Reyes", photo: null };

export const PEOPLE = [ADA, BEN, CAM];

/* A person none of the hooks knows. */
export const STRANGER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/* A response that nothing reads. */
export const RESPONSE = {} as unknown as Response;

/** A request with a query, as a page's load function reads it. */
export function request(query: Record<string, string> = {}): Request {
  return { params: {}, query } as unknown as Request;
}

/* Who the hooks say is signed in. A test changes the person with `as`. */
let signedIn: string | null = ADA.id;

/** Makes a person the current user of the hooks `setUp` passes. Null is nobody. */
export function as(person: ChatUser | null): void {
  signedIn = person === null ? null : person.id;
}

/** Checks that a call throws an error of the class, and returns the error. */
export function refuses(call: () => unknown, kind: new (...args: never[]) => Error): Error {
  const err = throws(call);

  assert(err instanceof kind, `expected a ${kind.name}, got ${err}`);

  return err;
}

/** A subject no other test uses: a deal with a new id. */
export function subject(kind: string = "deal"): Subject {
  return { kind, id: crypto.randomUUID() };
}

/**
 * Configures the package as an app would: every action allowed, three
 * people who can all be mentioned, and Ada signed in. `fns` replaces hooks.
 */
export function setUp(fns: WorkChatHooks = {}): void {
  signedIn = ADA.id;

  configure({}, {
    authorize: () => true,
    currentUserId: () => signedIn,
    users: (ids) => PEOPLE.filter((person) => ids.includes(person.id)),
    mentionable: () => PEOPLE,
    subjects: (subjects) => subjects.map((each) => ({ ...each, title: `Deal ${each.id.slice(0, 4)}` })),
    ...fns,
  });
}

/** Configures the package with a hook that allows only the actions named. */
export function allowOnly(actions: WorkChatAction[], fns: WorkChatHooks = {}): void {
  setUp({
    authorize: (action) => {
      if (!actions.includes(action)) {
        throw new ForbiddenError();
      }

      return true;
    },
    ...fns,
  });
}

/** The live rows of a subject as `openChat` opens them, for a test to write through. */
export function viewOf(of: Subject): LiveView<ChatMessage> {
  return messages.view(
    { subjectKind: of.kind, subjectId: of.id },
    { orderBy: "createdAt desc", limit: CHAT_PAGE_SIZE },
  );
}

/** Sends a message through a view of the subject as the current user, as the chat does. */
export function send(of: Subject, body: string): ChatMessage {
  return viewOf(of).insert({ body });
}

/** What a person has not read on a subject, read from the table. Null when they do not follow it. */
export function counts(of: Subject, person: ChatUser): { unread: number; unreadMentions: number } | null {
  return db.query<{ unread: number; unreadMentions: number }>`
    select
      unread,
      unreadMentions
    from workChat.followers
    where
      userId = ${person.id}
      and subjectKind = ${of.kind}
      and subjectId = ${of.id}
  `.first() ?? null;
}

/** Writes a viewer row a page last wrote some time ago, such as "91 seconds". */
export function writeViewer(listenerId: string, of: Subject, userId: string, ago: string): void {
  db.query`
    insert into workChat.viewers (
      listenerId,
      createdAt,
      updatedAt,
      subjectKind,
      subjectId,
      userId,
      host
    ) values (
      ${listenerId},
      now() - ${ago}::interval,
      now() - ${ago}::interval,
      ${of.kind},
      ${of.id},
      ${userId},
      'stopped-machine'
    )
  `;
}

/** The listener ids of a subject's viewer rows, read from the table. */
export function viewerRows(of: Subject): string[] {
  return viewerAges(of).map((row) => row[0]);
}

/** Each viewer row of a subject: its listener id, its person and the seconds since its page wrote it. */
export function viewerAges(of: Subject): [string, string, number][] {
  return db.query<{ listenerId: string; userId: string; age: number }>`
    select
      listenerId,
      userId,
      extract(epoch from now() - updatedAt)::int as age
    from workChat.viewers
    where
      subjectKind = ${of.kind}
      and subjectId = ${of.id}
    order by
      length(listenerId),
      listenerId
  `.all().map((row) => [row.listenerId, row.userId, row.age]);
}

/** The stored message, read from the table. */
export function stored(id: string): ChatMessage {
  return db.query<ChatMessage>`
    select
      id,
      createdAt,
      subjectKind,
      subjectId,
      userId,
      body,
      editedAt,
      deletedAt
    from workChat.messages
    where id = ${id}
  `.firstOrThrow();
}
