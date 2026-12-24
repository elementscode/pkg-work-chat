import { Channel, db } from "@elements/app";
import type { Listener } from "@elements/app";
import { hostname } from "#os";
import { ChatSignal, Subject } from "./models";

/* The most people a signal names. A signal travels through a Postgres
   notification, which holds under 8000 bytes. */
const PRESENT_SHOWN = 100;

/* How long a page's row is kept after its listener stops. A reload stops
   the old page's listener and starts the new page's in either order, and
   this keeps the person listed between the two. */
const LEAVE_MILLISECONDS = 3000;

/* How long a page's row counts after the page last wrote it. An open page
   writes its row again every 30 seconds, so a row older than this belongs
   to a page that is closed or to an app machine that stopped. The database
   compares the row's updatedAt with its own clock. */
const LEAVE_SECONDS = 90;

/**
 * What the open pages of a subject are told: who is viewing now, and who is
 * typing. Elements delivers a notification to every app machine, and each
 * machine sends it to its pages of that subject only.
 *
 * @server
 */
export const signals = new Channel<ChatSignal>("workChatSignals");

/* Deletes the rows of a subject that no page has written for LEAVE_SECONDS,
   and returns how many it deleted. A row another connection holds is left
   to that connection, so two connections never wait for each other. */
function removeStale(subject: Subject): number {
  return db.query<{ listenerId: string }>`
    delete from workChat.viewers
    where listenerId in (
      select listenerId
      from workChat.viewers
      where
        subjectKind = ${subject.kind}
        and subjectId = ${subject.id}
        and updatedAt < now() - ${LEAVE_SECONDS}::int * interval '1 second'
      order by listenerId
      for update skip locked
    )
    returning listenerId
  `.all().length;
}

/* The ids of the people whose pages wrote their rows within LEAVE_SECONDS. */
function liveIds(subject: Subject): string[] {
  return db.query<{ userId: string }>`
    select
      userId
    from workChat.viewers
    where
      subjectKind = ${subject.kind}
      and subjectId = ${subject.id}
      and updatedAt >= now() - ${LEAVE_SECONDS}::int * interval '1 second'
    group by userId
    order by
      min(createdAt),
      userId
    limit ${PRESENT_SHOWN}
  `.all().map((row) => row.userId);
}

/**
 * The ids of the people viewing a subject now, each once, the first to
 * arrive first. A row no page has written for LEAVE_SECONDS is not counted,
 * and is deleted.
 *
 * @server
 */
export function presentIds(subject: Subject): string[] {
  removeStale(subject);

  return liveIds(subject);
}

/* Tells the pages of a subject who is viewing it now. */
function announcePresent(subject: Subject): void {
  signals.notify({
    subjectKind: subject.kind,
    subjectId: subject.id,
    present: presentIds(subject),
  });
}

/* Writes a page's row: a new row, or the same row with the time of this
   write. Returns whether the row is new. A listener id that another person
   or another subject holds is left as it is. */
function write(listenerId: string, subject: Subject, userId: string): boolean {
  const row = db.query<{ added: boolean }>`
    insert into workChat.viewers (
      listenerId,
      subjectKind,
      subjectId,
      userId,
      host
    ) values (
      ${listenerId},
      ${subject.kind},
      ${subject.id},
      ${userId},
      ${hostname()}
    )
    on conflict (listenerId) do update set
      updatedAt = now()
    where
      viewers.subjectKind = excluded.subjectKind
      and viewers.subjectId = excluded.subjectId
      and viewers.userId = excluded.userId
    returning (xmax = 0) as added
  `.first();

  return row?.added === true;
}

/**
 * Records that a page showing the subject connected, and tells the others.
 *
 * @server
 */
export function join(listenerId: string, subject: Subject, userId: string): void {
  write(listenerId, subject, userId);
  announcePresent(subject);
}

/**
 * Writes an open page's row again, so the person stays listed. The other
 * pages are told only when the list changed: this page's row had been
 * deleted, or another page's row was deleted now.
 *
 * @server
 */
export function stay(listenerId: string, subject: Subject, userId: string): void {
  const stale = removeStale(subject);
  const added = write(listenerId, subject, userId);

  if (stale > 0 || added) {
    signals.notify({
      subjectKind: subject.kind,
      subjectId: subject.id,
      present: liveIds(subject),
    });
  }
}

/**
 * Removes a page's row, and tells the others.
 *
 * @server
 */
export function leave(listenerId: string, subject: Subject): void {
  db.query`
    delete from workChat.viewers
    where listenerId = ${listenerId}
  `;

  announcePresent(subject);
}

/**
 * A listener for one page view of a subject. The page's person is listed
 * as viewing from the moment the page connects until it closes, navigates
 * away, or has been unreachable for about two minutes. When the app machine
 * stops first, no disconnect runs, and the row stops counting LEAVE_SECONDS
 * after the page last wrote it. The caller has already been allowed to read
 * the subject.
 *
 * @server
 */
export function listenToSubject(subject: Subject, userId: string): Listener<ChatSignal> {
  return signals
    .listen({ filter: (signal) => signal.subjectKind === subject.kind && signal.subjectId === subject.id })
    .on("connect", (listener) => join(listener.id, subject, userId))
    .on("disconnect", (listener) => setTimeout(() => leave(listener.id, subject), LEAVE_MILLISECONDS));
}

/**
 * Tells the pages of a subject that a person is typing.
 *
 * @server
 */
export function announceTyping(subject: Subject, userId: string): void {
  signals.notify({
    subjectKind: subject.kind,
    subjectId: subject.id,
    typing: userId,
  });
}

/**
 * Deletes the viewer rows this app machine wrote. No app needs to call it:
 * a row a stopped machine left is not counted after LEAVE_SECONDS. A script
 * or a test calls it to empty the list at once.
 *
 * @server
 */
export function clearViewers(): void {
  db.query`
    delete from workChat.viewers
    where host = ${hostname()}
  `;
}
