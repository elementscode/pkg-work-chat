import { LiveView, db } from "@elements/app";
import type { Listener } from "@elements/app";
import { allowed, authorize, currentUser, mentionableOf, usersOf } from "./configure";
import { checkedSubject, messages } from "./messages";
import {
  CHAT_PAGE_SIZE,
  ChatMessage,
  ChatSignal,
  ChatUser,
  Subject,
  WorkChatAction,
  mentionedIds,
} from "./models";
import { listenToSubject, presentIds } from "./presence";

/**
 * What `<Chat>` draws: one subject's conversation for the current user.
 * `openChat` returns it, and the app's page passes it to the template as
 * `data`.
 */
export interface ChatData {
  subject: Subject;

  /** The current user's id. */
  me: string;

  /** The newest messages, live. `more()` reads the page before them. */
  messages: LiveView<ChatMessage>;

  /** Who is viewing and who is typing, as they change. */
  signals: Listener<ChatSignal>;

  /** The ids of the people viewing when the page was read. */
  present: string[];

  /**
   * The people the chat can name: who can be mentioned, who wrote or is
   * mentioned in the messages read, who is viewing, and the current user.
   */
  people: ChatUser[];

  /** The people typing @ offers. */
  mentionable: ChatUser[];

  /**
   * When the current user last read the conversation, if something has
   * been written since. Null when nothing is unread.
   */
  unreadSince: Date | null;

  /** Whether the current user may write a message. */
  canPost: boolean;

  /** Whether the current user may delete another person's message. */
  canModerate: boolean;
}

/* The people among the ids that the people already known do not include. */
function missing(ids: string[], known: ChatUser[]): string[] {
  return [...new Set(ids)].filter((id) => !known.some((person) => person.id === id));
}

/**
 * Opens a subject's conversation for the current user: the newest messages
 * as live rows, and a listener that says who is viewing and typing. The
 * app's authorize hook must allow the Read action on the subject, and a
 * page that is refused is given nothing. The app's route calls it and
 * passes the answer to `<Chat>` as `data`.
 *
 * @server
 */
export function openChat(subject: Subject): ChatData {
  const checked = checkedSubject(subject);

  authorize(WorkChatAction.Read, checked);

  const me = currentUser();

  // The listener is made before the rows are read, so a person who arrives
  // between the two is in a signal this page receives.
  const signals = listenToSubject(checked, me);

  const view = messages.view(
    { subjectKind: checked.kind, subjectId: checked.id },
    { orderBy: "createdAt desc", limit: CHAT_PAGE_SIZE },
  );

  const unread = db.query<{ lastReadAt: Date }>`
    select lastReadAt
    from workChat.followers
    where
      userId = ${me}
      and subjectKind = ${checked.kind}
      and subjectId = ${checked.id}
      and unread > 0
  `.first();

  const present = presentIds(checked);
  const mentionable = mentionableOf(checked);
  const named = [me, ...present];

  for (const message of view) {
    named.push(message.userId, ...mentionedIds(message.body));
  }

  return {
    subject: checked,
    me,
    messages: view,
    signals,
    present,
    people: [...mentionable, ...usersOf(missing(named, mentionable))],
    mentionable,
    unreadSince: unread?.lastReadAt ?? null,
    canPost: allowed(WorkChatAction.Post, checked),
    canModerate: allowed(WorkChatAction.Moderate, checked),
  };
}
