import { authorize, currentUser, usersOf } from "./configure";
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
