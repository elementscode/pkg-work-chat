import { ForbiddenError, LiveTable, LiveView, ValidationError, db, sql } from "@elements/app";
import { allowed, authorize, currentUser } from "./configure";
import { checkedSubject, lockSubject } from "./messages";
import { Follower, Subject, UnreadCount, WorkChatAction, isId, isSubject } from "./models";

/**
 * The follower rows as live rows: one person's rows that have something
 * unread. A view is opened on one person by `watchUnread`, and Elements
 * sends a view only the rows of its person. A row is sent when a trigger
 * changes its count, and removed from the page when it is read. No page
 * writes through a view: `markRead` is the one change a person makes.
 *
 * @server
 */
export let followers: LiveTable<Follower> = new LiveTable<Follower>({
  table: "work_chat.followers",
  channel: "work_chat_followers",
  fields: [
    "userId",
    "subjectKind",
    "subjectId",
    "lastReadAt",
    "unread",
    "unreadMentions",
  ],

  select: ({ userId }) => sql`
    select
      id,
      userId,
      subjectKind,
      subjectId,
      lastReadAt,
      unread,
      unreadMentions
    from workChat.followers
    where
      userId = ${userId}
      and (unread > 0 or unreadMentions > 0)
  `,

  insert: () => {
    throw new ForbiddenError();
  },

  update: () => {
    throw new ForbiddenError();
  },

  delete: () => {
    throw new ForbiddenError();
  },
});

/**
 * The current user's unread counts as live rows, for `<UnreadBadge>`: one
 * row for each subject with something unread. One view serves every badge
 * of a page. The app's authorize hook is asked for the Read action with a
 * null subject, and then once for each subject with something unread. A
 * subject the person may no longer read is unfollowed, so the view holds
 * no row of it and is sent none later.
 *
 * @server
 */
export function watchUnread(): LiveView<Follower> {
  authorize(WorkChatAction.Read, null);

  const me = currentUser();

  const unread = db.query<Subject>`
    select
      subjectKind as kind,
      subjectId as id
    from workChat.followers
    where
      userId = ${me}
      and (unread > 0 or unreadMentions > 0)
  `.all();

  for (const subject of unread) {
    if (!allowed(WorkChatAction.Read, subject)) {
      unfollow(subject, me);
    }
  }

  return followers.view({ userId: me });
}

const NOT_A_PERSON = "A person's id is a UUID.";

/* The id of a person, or a ValidationError. */
function checkedUser(userId: unknown): string {
  if (!isId(userId)) {
    throw new ValidationError(NOT_A_PERSON);
  }

  return userId;
}

/**
 * The ids of a list of people, each once, in the order given. A value that
 * is not a list, or a list with an item that is not the text of an id, is a
 * ValidationError.
 */
export function checkedUsers(userIds: unknown): string[] {
  if (!Array.isArray(userIds)) {
    throw new ValidationError(NOT_A_PERSON);
  }

  return [...new Set(userIds.map(checkedUser))];
}

/**
 * What a person has not read on each of the subjects, in one query. A
 * subject the person does not follow, or has read, is in the answer with
 * zeros, in the order given.
 *
 * @server
 */
export function unreadCounts(userId: string, subjects: Subject[]): UnreadCount[] {
  const asked = subjects.filter(isSubject);

  const rows = db.query<UnreadCount>`
    select
      subjectKind as kind,
      subjectId as id,
      unread,
      unreadMentions
    from workChat.followers
    where
      userId = ${checkedUser(userId)}
      and (subjectKind, subjectId) in (
        select
          kind,
          id
        from unnest(
          ${asked.map((subject) => subject.kind)}::text[],
          ${asked.map((subject) => subject.id)}::uuid[]
        ) as asked (kind, id)
      )
  `.all();

  return subjects.map((subject) => {
    const row = rows.find((each) => each.kind === subject.kind && each.id === subject.id);

    return {
      kind: subject.kind,
      id: subject.id,
      unread: row?.unread ?? 0,
      unreadMentions: row?.unreadMentions ?? 0,
    };
  });
}

/**
 * What a person has not read over every subject they follow.
 *
 * @server
 */
export function unreadTotal(userId: string): { unread: number; unreadMentions: number } {
  return db.query<{ unread: number; unreadMentions: number }>`
    select
      coalesce(sum(unread), 0)::int as unread,
      coalesce(sum(unreadMentions), 0)::int as unreadMentions
    from workChat.followers
    where userId = ${checkedUser(userId)}
  `.firstOrThrow();
}

/**
 * Makes a person a follower of a subject, so messages written from now on
 * count as unread for them. A person also becomes a follower by writing a
 * message or by being mentioned. Following twice changes nothing.
 *
 * @server
 */
export function follow(subject: Subject, userId: string): void {
  const checked = checkedSubject(subject);
  const person = checkedUser(userId);

  db.tx(() => {
    lockSubject(checked);

    db.query`
      insert into workChat.followers (
        userId,
        subjectKind,
        subjectId,
        lastReadAt
      ) values (
        ${person},
        ${checked.kind},
        ${checked.id},
        clock_timestamp()
      )
      on conflict on constraint followersUserSubject do nothing
    `;
  });
}

/**
 * Ends a person's following of a subject, and with it their unread count.
 *
 * @server
 */
export function unfollow(subject: Subject, userId: string): void {
  const checked = checkedSubject(subject);

  db.query`
    delete from workChat.followers
    where
      userId = ${checkedUser(userId)}
      and subjectKind = ${checked.kind}
      and subjectId = ${checked.id}
  `;
}

/**
 * Marks a subject read for a person: nothing unread, as of now. It answers
 * whether a count changed. A person who does not follow the subject has no
 * count, and nothing is written.
 *
 * @server
 */
export function recordRead(subject: Subject, userId: string): boolean {
  const checked = checkedSubject(subject);
  const person = checkedUser(userId);

  return db.tx(() => {
    lockSubject(checked);

    return !db.query`
      update workChat.followers
      set
        unread = 0,
        unreadMentions = 0,
        lastReadAt = clock_timestamp()
      where
        userId = ${person}
        and subjectKind = ${checked.kind}
        and subjectId = ${checked.id}
        and (unread > 0 or unreadMentions > 0)
      returning id
    `.empty();
  });
}
