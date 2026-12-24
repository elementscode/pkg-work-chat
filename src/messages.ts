import { ForbiddenError, LiveTable, NotFoundError, ValidationError, db } from "@elements/app";
import {
  allowed,
  authorize,
  currentUser,
  mentionableOf,
  reportMention,
  reportMessage,
  seersOf,
  usersOf,
} from "./configure";
import {
  ChatMessage,
  ChatUser,
  MESSAGES_A_MINUTE,
  MESSAGE_LIMIT,
  Subject,
  WorkChatAction,
  isId,
  isSubject,
  mentionedIds,
  plainText,
} from "./models";

/* A message to store: the record it is about, who wrote it and the text. */
interface NewMessage {
  /** The id the browser gave the row it already shows. Left out, the database gives one. */
  id?: string;
  subject: Subject;
  userId: string;
  body: string;

  /** When it was written. Left out, it is now. */
  createdAt?: Date;
}

/** The subject, or a ValidationError that says what a subject is. */
export function checkedSubject(subject: unknown): Subject {
  if (!isSubject(subject)) {
    throw new ValidationError(
      "A subject is { kind, id }: a kind of lower case letters, digits and dashes, and an id that is a UUID.",
    );
  }

  return { kind: subject.kind, id: subject.id };
}

/* The id of a person, or a ValidationError. */
function checkedUser(userId: unknown): string {
  if (!isId(userId)) {
    throw new ValidationError("A message needs the id of the person who wrote it, a UUID.");
  }

  return userId;
}

/* The id a page gave the message it sends, or undefined when it gave none.
   Any other value is refused with a ValidationError. */
function checkedNewId(id: unknown): string | undefined {
  if (id === undefined) {
    return undefined;
  }

  if (!isId(id)) {
    throw new ValidationError("A message's id is a UUID.");
  }

  return id;
}

/* The id of the message a page changes. A value that is not the text of an
   id is answered as an id the subject has no message for. */
function checkedMessageId(id: unknown): string {
  if (!isId(id)) {
    throw new NotFoundError();
  }

  return id;
}

/* The text of a message, or a ValidationError that says what is wrong with it. */
function checkedBody(body: unknown): string {
  const text = typeof body === "string" ? body.trim() : "";

  if (text === "") {
    throw new ValidationError("A message needs some text.");
  }

  if (text.length > MESSAGE_LIMIT) {
    throw new ValidationError(`A message holds at most ${MESSAGE_LIMIT} characters. This one has ${text.length}.`);
  }

  return text;
}

/* Refuses a body that mentions a person who cannot see the subject. */
function checkMentions(ids: string[], people: ChatUser[]): void {
  for (const id of ids) {
    if (!people.some((person) => person.id === id)) {
      throw new ValidationError("A message can mention only a person who can see this conversation.");
    }
  }
}

/* Refuses a message from a person who wrote the limit in the last minute. */
function checkPace(userId: string): void {
  const recent = db.query<{ count: number }>`
    select count(*)::int as count
    from workChat.messages
    where
      userId = ${userId}
      and createdAt > clock_timestamp() - interval '1 minute'
  `.firstOrThrow().count;

  if (recent >= MESSAGES_A_MINUTE) {
    throw new ValidationError(
      `You have sent ${MESSAGES_A_MINUTE} messages in the last minute. Wait a moment, then send again.`,
    );
  }
}

/**
 * Makes the writes on one subject take turns, until the transaction ends.
 * A message, a new follower and a read each change what is unread for the
 * subject's followers, and in turn each sees what the one before it wrote,
 * so the stored counts are exactly the rows they count. Call it first in a
 * `db.tx()`.
 *
 * @server
 */
export function lockSubject(subject: Subject): void {
  db.query`
    select pg_advisory_xact_lock(hashtextextended(${`work-chat:${subject.kind}:${subject.id}`}, 0))
  `;
}

/* Makes each person a follower of the subject who is not one yet, with
   nothing unread. The rows are written in the order of the ids, so two
   transactions that add the same people never wait on each other in a
   circle. */
function ensureFollowers(subject: Subject, userIds: string[]): void {
  db.query`
    insert into workChat.followers (
      userId,
      subjectKind,
      subjectId,
      lastReadAt
    )
    select
      person,
      ${subject.kind},
      ${subject.id},
      clock_timestamp()
    from unnest(${userIds}::uuid[]) as person
    order by person
    on conflict on constraint followersUserSubject do nothing
  `;
}

/* Ends the following of everyone who follows the subject and is not among
   the people who can see it. It runs before a message is counted, so a
   person the app removed from a record gets no count for a message written
   after that, and the open pages of that person are sent the row's removal. */
function endFollowing(subject: Subject, seers: string[]): void {
  db.query`
    delete from workChat.followers
    where
      subjectKind = ${subject.kind}
      and subjectId = ${subject.id}
      and not (userId = any(${seers}::uuid[]))
  `;
}

/* Writes a mention row for each person, and tells the app's onMention hook. */
function addMentions(message: ChatMessage, userIds: string[], people: ChatUser[]): void {
  if (userIds.length === 0) {
    return;
  }

  db.query`
    insert into workChat.mentions (
      messageId,
      userId,
      createdAt
    )
    select
      ${message.id},
      person,
      clock_timestamp()
    from unnest(${userIds}::uuid[]) as person
    order by person
    on conflict on constraint mentionsMessageIdUserId do nothing
  `;

  const text = plainText(message.body, people);

  for (const userId of userIds) {
    reportMention({
      subject: { kind: message.subjectKind, id: message.subjectId },
      messageId: message.id,
      mentionedUserId: userId,
      byUserId: message.userId,
      text,
    });
  }
}

/* The people a body mentions other than its author, who is not told about
   their own message. */
function mentionedOthers(body: string, authorId: string): string[] {
  return mentionedIds(body).filter((id) => id !== authorId);
}

/* Stores a message with its mentions in one transaction, makes its author
   and the people it mentions followers of the subject, and tells the app's
   hooks. A throw in a hook undoes all of it. people is who the names of the
   mentions are read from. */
function storeMessage(input: NewMessage, people: ChatUser[]): ChatMessage {
  const mentioned = mentionedOthers(input.body, input.userId);
  const seers = seersOf(input.subject);

  return db.tx(() => {
    lockSubject(input.subject);

    if (seers !== null) {
      endFollowing(input.subject, [...seers, input.userId, ...mentioned]);
    }

    ensureFollowers(input.subject, [input.userId, ...mentioned]);

    const message = db.query<ChatMessage>`
      insert into workChat.messages (
        id,
        subjectKind,
        subjectId,
        userId,
        body,
        createdAt
      ) values (
        coalesce(${input.id ?? null}::uuid, uuidGenerateV7()),
        ${input.subject.kind},
        ${input.subject.id},
        ${input.userId},
        ${input.body},
        coalesce(${input.createdAt ?? null}::timestamptz, clock_timestamp())
      )
      returning
        id,
        createdAt,
        subjectKind,
        subjectId,
        userId,
        body,
        editedAt,
        deletedAt
    `.firstOrThrow();

    addMentions(message, mentioned, people);

    reportMessage({
      subject: input.subject,
      messageId: message.id,
      userId: message.userId,
      text: plainText(message.body, people),
      createdAt: message.createdAt,
    });

    return message;
  });
}

/**
 * Stores a message on a subject as a person, with no access check, no
 * limit on how fast and no check of who it mentions: for the app's own
 * code, a job or a seed. Every open page of the subject receives it. The
 * `onMessage` and `onMention` hooks are called as for a message a person
 * sends.
 *
 * @server
 */
export function recordMessage(input: NewMessage): ChatMessage {
  const subject = checkedSubject(input.subject);
  const userId = checkedUser(input.userId);
  const body = checkedBody(input.body);
  const people = usersOf(mentionedIds(body));

  return storeMessage({ id: input.id, subject, userId, body, createdAt: input.createdAt }, people);
}

/* The message a person sends from the chat: checked, limited and stored.
   id is the checked id the page gave it, or undefined. */
function postMessage(id: string | undefined, text: unknown, subject: Subject): ChatMessage {
  const userId = currentUser();
  const body = checkedBody(text);
  const people = mentionableOf(subject);

  checkMentions(mentionedOthers(body, userId), people);
  checkPace(userId);

  return storeMessage({ id, subject, userId, body }, people);
}

/* The stored message of a subject, locked until the transaction ends, or
   null when the subject has no message with the id. A message of another
   subject is not found, so a page can change only the messages of the
   subject it was opened on. */
function lockedMessage(id: string, subject: Subject): ChatMessage | null {
  const message = db.query<ChatMessage>`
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
    where
      id = ${id}
      and subjectKind = ${subject.kind}
      and subjectId = ${subject.id}
    for update
  `.first();

  return message ?? null;
}

/* Changes the text of the current user's own message, and its mentions
   with it. The app's onMention hook hears of each person the new text adds.
   Another person's message is answered as an id the subject has no message
   for, with a NotFoundError, so the answer does not say whether the id
   names a message. */
function editMessage(id: string, text: unknown, subject: Subject): ChatMessage {
  const userId = currentUser();
  const body = checkedBody(text);
  const people = mentionableOf(subject);

  return db.tx(() => {
    lockSubject(subject);

    const stored = lockedMessage(id, subject);

    if (stored === null || stored.userId !== userId) {
      throw new NotFoundError();
    }

    if (stored.deletedAt !== null) {
      throw new ForbiddenError();
    }

    if (stored.body === body) {
      return stored;
    }

    const before = mentionedOthers(stored.body, userId);
    const after = mentionedOthers(body, userId);
    const added = after.filter((id) => !before.includes(id));

    checkMentions(added, people);
    ensureFollowers(subject, added);

    db.query`
      delete from workChat.mentions
      where
        messageId = ${stored.id}
        and not (userId = any(${after}::uuid[]))
    `;

    const message = db.query<ChatMessage>`
      update workChat.messages
      set
        body = ${body},
        editedAt = clock_timestamp()
      where id = ${stored.id}
      returning
        id,
        createdAt,
        subjectKind,
        subjectId,
        userId,
        body,
        editedAt,
        deletedAt
    `.firstOrThrow();

    addMentions(message, added, people);

    return message;
  });
}

/* Deletes a message: its text and its mentions are removed and its row
   stays, marked deleted. A person deletes their own message, and another
   person's with the Moderate action. Deleting a deleted message changes
   nothing. For an id the subject has no message for, a person without the
   Moderate action is refused as for another person's message, so the
   answer does not say whether the id names a message, and only a person
   with it gets the NotFoundError. */
function removeMessage(id: string, subject: Subject): ChatMessage {
  const userId = currentUser();

  return db.tx(() => {
    lockSubject(subject);

    const stored = lockedMessage(id, subject);

    if (stored === null) {
      authorize(WorkChatAction.Moderate, subject);

      throw new NotFoundError();
    }

    if (stored.userId !== userId) {
      authorize(WorkChatAction.Moderate, subject);
    }

    if (stored.deletedAt !== null) {
      return stored;
    }

    db.query`
      delete from workChat.mentions
      where messageId = ${stored.id}
    `;

    return db.query<ChatMessage>`
      update workChat.messages
      set
        body = '',
        deletedAt = clock_timestamp()
      where id = ${stored.id}
      returning
        id,
        createdAt,
        subjectKind,
        subjectId,
        userId,
        body,
        editedAt,
        deletedAt
    `.firstOrThrow();
  });
}

/* The subject a row of a view names. The view fills both columns from the
   partition it was opened on. */
function subjectOf(item: Partial<ChatMessage>): Subject {
  return checkedSubject({ kind: item.subjectKind, id: item.subjectId });
}

/**
 * The messages as live rows. A view is opened on one subject by `openChat`,
 * after the app's authorize hook allowed the Read action on that subject,
 * and Elements sends a view only the rows of its subject. An insert through
 * a view is a message the current user sends. An update is an edit of
 * their own message, or with a deletedAt a delete. Each write asks the
 * authorize hook again.
 *
 * @server
 */
export let messages: LiveTable<ChatMessage> = new LiveTable<ChatMessage>({
  table: "work_chat.messages",
  channel: "work_chat_messages",
  fields: [
    "subjectKind",
    "subjectId",
    "userId",
    "body",
    "editedAt",
    "deletedAt",
    { name: "createdAt", readonly: true },
  ],

  // The subject and the id are read once, before the hook is asked, and
  // the hook, the lookup and the write all use those two values.
  insert: (item) => {
    const subject = subjectOf(item);
    const id = checkedNewId(item.id);

    authorize(WorkChatAction.Post, subject);

    return postMessage(id, item.body, subject);
  },

  update: (item) => {
    const subject = subjectOf(item);
    const id = checkedMessageId(item.id);

    authorize(WorkChatAction.Post, subject);

    return item.deletedAt ? removeMessage(id, subject) : editMessage(id, item.body, subject);
  },

  // A message is deleted by an update that sets deletedAt, so its row stays.
  delete: () => {
    throw new ForbiddenError();
  },
});

/**
 * Whether the current session may delete another person's message on the
 * subject.
 *
 * @server
 */
export function canModerate(subject: Subject): boolean {
  return allowed(WorkChatAction.Moderate, subject);
}

/**
 * Deletes everything the package holds about a subject: its messages, their
 * mentions, who follows it and who is viewing it. The app calls it when it
 * deletes the record. An open page of the subject loses its messages.
 *
 * @server
 */
export function deleteConversation(subject: Subject): void {
  const checked = checkedSubject(subject);

  db.tx(() => {
    lockSubject(checked);

    db.query`
      delete from workChat.followers
      where
        subjectKind = ${checked.kind}
        and subjectId = ${checked.id}
    `;

    db.query`
      delete from workChat.viewers
      where
        subjectKind = ${checked.kind}
        and subjectId = ${checked.id}
    `;

    db.query`
      delete from workChat.messages
      where
        subjectKind = ${checked.kind}
        and subjectId = ${checked.id}
    `;
  });
}
