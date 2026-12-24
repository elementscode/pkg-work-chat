import { db } from "@elements/app";
import { authorize, currentUser, mentionableOf, usersOf } from "./configure";
import { checkedSubject } from "./messages";
import { ChatUser, Subject, WorkChatAction, isId } from "./models";
import { announceTyping, stay } from "./presence";
import { recordRead } from "./unread";

/* The most people one call names. */
const USERS_A_CALL = 100;

/* The most characters a listener id holds. Elements writes one in 22. */
const LISTENER_ID_LIMIT = 64;

/**
 * Marks a subject read for the current user. The chat calls it when the
 * conversation is open and its newest message is in view.
 *
 * @rpc
 */
export function markRead(subject: Subject): void {
  authorize(WorkChatAction.Read, checkedSubject(subject));

  recordRead(subject, currentUser());
}

/**
 * Tells the other open pages of a subject that the current user is typing.
 * The chat calls it at most once every two seconds while a person types.
 *
 * @rpc
 */
export function sendTyping(subject: Subject): void {
  authorize(WorkChatAction.Post, checkedSubject(subject));

  announceTyping(checkedSubject(subject), currentUser());
}

/**
 * Keeps the current user listed as viewing a subject. An open chat calls it
 * every 30 seconds with the id of its listener, and the page's viewer row
 * is written again.
 *
 * @rpc
 */
export function keepViewing(subject: Subject, listenerId: string): void {
  authorize(WorkChatAction.Read, checkedSubject(subject));

  if (typeof listenerId !== "string" || listenerId === "" || listenerId.length > LISTENER_ID_LIMIT) {
    return;
  }

  stay(listenerId, checkedSubject(subject), currentUser());
}

/* The people among the ids that a page of the subject shows: who wrote one
   of its messages, who is mentioned in one, who is viewing it, and who the
   app's mentionable hook says can see it. */
function shownOn(subject: Subject, ids: string[]): string[] {
  const stored = db.query<{ userId: string }>`
    select m.userId
    from workChat.messages m
    where
      m.subjectKind = ${subject.kind}
      and m.subjectId = ${subject.id}
      and m.userId = any(${ids}::uuid[])
    union
    select n.userId
    from workChat.mentions n
    join workChat.messages m on m.id = n.messageId
    where
      m.subjectKind = ${subject.kind}
      and m.subjectId = ${subject.id}
      and n.userId = any(${ids}::uuid[])
    union
    select v.userId
    from workChat.viewers v
    where
      v.subjectKind = ${subject.kind}
      and v.subjectId = ${subject.id}
      and v.userId = any(${ids}::uuid[])
  `.all().map((row) => row.userId);

  const mentionable = mentionableOf(subject).map((person) => person.id);

  return ids.filter((id) => stored.includes(id) || mentionable.includes(id));
}

/**
 * The names of people a page of the subject does not know yet, such as the
 * author of a message who could not see the subject when the page opened.
 * It names only the people the subject shows: the authors of its messages,
 * the people mentioned in them, the people viewing it and the people the
 * app's `mentionable` hook returns. Any other id is left out of the answer.
 *
 * @rpc
 */
export function chatUsers(subject: Subject, ids: string[]): ChatUser[] {
  const checked = checkedSubject(subject);

  authorize(WorkChatAction.Read, checked);

  const asked = [...new Set(ids.filter(isId).map((id) => id.toLowerCase()))].slice(0, USERS_A_CALL);

  if (asked.length === 0) {
    return [];
  }

  return usersOf(shownOn(checked, asked));
}
