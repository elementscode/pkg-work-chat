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

/**
 * What the open pages of a subject are told: who is viewing now, and who is
 * typing. Elements delivers a notification to every app machine, and each
 * machine sends it to its pages of that subject only.
 *
 * @server
 */
export const signals = new Channel<ChatSignal>("workChatSignals");

/**
 * The ids of the people viewing a subject now, each once, the first to
 * arrive first.
 *
 * @server
 */
export function presentIds(subject: Subject): string[] {
  return db.query<{ userId: string }>`
    select
      userId
    from workChat.viewers
    where
      subjectKind = ${subject.kind}
      and subjectId = ${subject.id}
    group by userId
    order by
      min(createdAt),
      userId
    limit ${PRESENT_SHOWN}
  `.all().map((row) => row.userId);
}

/* Tells the pages of a subject who is viewing it now. */
function announcePresent(subject: Subject): void {
  signals.notify({
    subjectKind: subject.kind,
    subjectId: subject.id,
    present: presentIds(subject),
  });
}

/**
 * Records that a page showing the subject connected, and tells the others.
 *
 * @server
 */
export function join(listenerId: string, subject: Subject, userId: string): void {
  db.query`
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
    on conflict (listenerId) do nothing
  `;

  announcePresent(subject);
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
 * away, or has been unreachable for about two minutes. The caller has
 * already been allowed to read the subject.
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
 * Removes the viewer rows this app machine left when it last stopped, such
 * as after a crash. The app calls it once, after `app.start(config)`. Each
 * machine removes only its own rows.
 *
 * @server
 */
export function clearViewers(): void {
  db.query`
    delete from workChat.viewers
    where host = ${hostname()}
  `;
}
