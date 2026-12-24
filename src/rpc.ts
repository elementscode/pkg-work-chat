import type { Listener } from "@elements/app";
import { authorize, currentUser, usersOf } from "./configure";
import { checkedSubject } from "./messages";
import { ChatSignal, ChatUser, Subject, WorkChatAction, isId } from "./models";
import { announceTyping, listenToSubject, presentIds } from "./presence";
import { recordRead } from "./unread";

/* The most people one call names. */
const USERS_A_CALL = 100;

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
 * The names of people a page of the subject does not know yet, such as the
 * author of a message who could not see the subject when the page opened.
 *
 * @rpc
 */
export function chatUsers(subject: Subject, ids: string[]): ChatUser[] {
  authorize(WorkChatAction.Read, checkedSubject(subject));

  return usersOf(ids.filter(isId).slice(0, USERS_A_CALL));
}

/** Who is viewing a subject, and the listener that says when that changes. */
export interface Watch {
  signals: Listener<ChatSignal>;
  present: string[];
}

/**
 * A new listener for a page of the subject whose first one was stopped. The
 * chat stops its listener when its tab has been hidden for a minute, so the
 * person is no longer listed as viewing, and calls this when the tab is
 * shown again.
 *
 * @rpc
 */
export function watchSubject(subject: Subject): Watch {
  authorize(WorkChatAction.Read, checkedSubject(subject));

  const checked = checkedSubject(subject);
  const signals = listenToSubject(checked, currentUser());

  return { signals, present: presentIds(checked) };
}
