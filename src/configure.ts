import { AuthError, ForbiddenError } from "@elements/app";
import { ChatUser, Mention, PostedMessage, Subject, SubjectTitle, WorkChatAction } from "./models";

/** The package reads no value from the app's config.jsoc. */
export interface WorkChatOptions {}

/**
 * Functions the app passes to the package. A plain verb or noun is a
 * function the app supplies, and a name that starts with `on` is an event
 * the package reports. Each may return a promise, as a function that reads
 * the app's database does.
 */
export interface WorkChatHooks {
  /**
   * Decides whether the signed-in user may take an action on a subject.
   * It returns true to allow it. Any other answer refuses: false, nothing,
   * or no `authorize` passed. It may also throw to refuse, and that error is
   * thrown on unchanged. With nobody signed in, which is a `currentUserId`
   * that answers null or is not passed, the package refuses with a
   * AuthError and does not call it. The subject is null when the inbox is opened and
   * when a person's own unread rows are read, which name no one record.
   */
  authorize?: (action: WorkChatAction, subject: Subject | null) => boolean | Promise<boolean>;

  /** The id of the current user: who writes a message and whose unread counts are shown. Null is nobody. */
  currentUserId?: () => string | null | Promise<string | null>;

  /**
   * The name, and the picture if there is one, of each person among the
   * ids. A person it leaves out is shown as "Someone".
   */
  users?: (ids: string[]) => ChatUser[] | Promise<ChatUser[]>;

  /**
   * The people who can see a subject. Typing @ offers them, and a message
   * can mention only them. When a message is stored, a follower of the
   * subject who is not among them stops following it, so a person the app
   * removed from a record receives no more of its unread counts. With no
   * hook the chat offers nobody and no follower is removed.
   */
  mentionable?: (subject: Subject) => ChatUser[] | Promise<ChatUser[]>;

  /**
   * The name of each subject among those given that the current user may
   * see, for the inbox. A subject it leaves out is not listed.
   */
  subjects?: (subjects: Subject[]) => SubjectTitle[] | Promise<SubjectTitle[]>;

  /**
   * Called after a message is stored, inside the transaction that stores
   * it, so a throw undoes the message.
   */
  onMessage?: (message: PostedMessage) => void | Promise<void>;

  /**
   * Called once for each person a new message names, and for each person
   * an edit adds, inside the transaction that stores the message. The app
   * sends its own email or notification from it.
   */
  onMention?: (mention: Mention) => void | Promise<void>;
}

let hooks: WorkChatHooks = {};

/**
 * Sets the hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: WorkChatOptions, fns?: WorkChatHooks): void {
  hooks = { ...fns };
}

/**
 * Throws unless the app's `authorize` hook returns true for the action on
 * the subject. The package decides: no hook, false, nothing or any other
 * answer is a ForbiddenError. An error the hook throws is thrown on
 * unchanged.
 *
 * The build awaits the call, because the hook may read the app's database.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: WorkChatAction, subject: Subject | null = null): void {
  throw new Error("@elements/work-chat: authorize() is called through authorizeAsync().");
}

/** @server */
export async function authorizeAsync(action: WorkChatAction, subject: Subject | null = null): Promise<void> {
  // Nobody is signed in. The package has no public action, so
  // currentUserAsync refuses here, with the error of a missing sign-in, and
  // the hook is never asked to decide for nobody.
  await currentUserAsync();

  if (!hooks.authorize) {
    throw new ForbiddenError();
  }

  if ((await hooks.authorize(action, subject)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * Whether the app's `authorize` hook returns true for the action on the
 * subject. The chat asks it to decide what to show, such as the composer
 * for the Post action. Only true is yes. A hook that throws a
 * ForbiddenError also answers no, and any other error it throws is thrown
 * on unchanged.
 *
 * @server
 * @redirect to=allowedAsync
 */
export function allowed(action: WorkChatAction, subject: Subject | null = null): boolean {
  throw new Error("@elements/work-chat: allowed() is called through allowedAsync().");
}

/** @server */
export async function allowedAsync(action: WorkChatAction, subject: Subject | null = null): Promise<boolean> {
  try {
    await authorizeAsync(action, subject);

    return true;
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return false;
    }

    throw err;
  }
}

/**
 * The id of the current user from the app's hook. With no hook, or with
 * nobody signed in, it throws an AuthError: nobody is no one who can
 * read or write a conversation.
 *
 * @server
 * @redirect to=currentUserAsync
 */
export function currentUser(): string {
  throw new Error("@elements/work-chat: currentUser() is called through currentUserAsync().");
}

/** @server */
export async function currentUserAsync(): Promise<string> {
  const id = hooks.currentUserId ? await hooks.currentUserId() : null;

  if (typeof id !== "string" || id === "") {
    throw new AuthError();
  }

  return id.toLowerCase();
}

/**
 * The people among the ids, from the app's `users` hook. With no hook it
 * is nobody, and the chat shows each as "Someone".
 *
 * @server
 * @redirect to=usersOfAsync
 */
export function usersOf(ids: string[]): ChatUser[] {
  throw new Error("@elements/work-chat: usersOf() is called through usersOfAsync().");
}

/** @server */
export async function usersOfAsync(ids: string[]): Promise<ChatUser[]> {
  if (!hooks.users || ids.length === 0) {
    return [];
  }

  return (await hooks.users(ids)).map(person);
}

/**
 * The people who can see the subject, from the app's `mentionable` hook,
 * or nobody with no hook.
 *
 * @server
 * @redirect to=mentionableOfAsync
 */
export function mentionableOf(subject: Subject): ChatUser[] {
  throw new Error("@elements/work-chat: mentionableOf() is called through mentionableOfAsync().");
}

/** @server */
export async function mentionableOfAsync(subject: Subject): Promise<ChatUser[]> {
  return hooks.mentionable ? (await hooks.mentionable(subject)).map(person) : [];
}

/**
 * The ids of the people who can see the subject, from the app's
 * `mentionable` hook, or null with no hook: the package then does not know
 * who can see it.
 *
 * @server
 * @redirect to=seersOfAsync
 */
export function seersOf(subject: Subject): string[] | null {
  throw new Error("@elements/work-chat: seersOf() is called through seersOfAsync().");
}

/** @server */
export async function seersOfAsync(subject: Subject): Promise<string[] | null> {
  return hooks.mentionable ? (await hooks.mentionable(subject)).map((user) => user.id.toLowerCase()) : null;
}

/**
 * The names of the subjects the current user may see, from the app's
 * `subjects` hook, or none with no hook.
 *
 * @server
 * @redirect to=subjectTitlesAsync
 */
export function subjectTitles(subjects: Subject[]): SubjectTitle[] {
  throw new Error("@elements/work-chat: subjectTitles() is called through subjectTitlesAsync().");
}

/** @server */
export async function subjectTitlesAsync(subjects: Subject[]): Promise<SubjectTitle[]> {
  return hooks.subjects && subjects.length > 0 ? await hooks.subjects(subjects) : [];
}

/**
 * Tells the app's `onMessage` hook that a message was stored.
 *
 * @server
 * @redirect to=reportMessageAsync
 */
export function reportMessage(message: PostedMessage): void {
  throw new Error("@elements/work-chat: reportMessage() is called through reportMessageAsync().");
}

/** @server */
export async function reportMessageAsync(message: PostedMessage): Promise<void> {
  if (hooks.onMessage) {
    await hooks.onMessage(message);
  }
}

/**
 * Tells the app's `onMention` hook that a message names a person.
 *
 * @server
 * @redirect to=reportMentionAsync
 */
export function reportMention(mention: Mention): void {
  throw new Error("@elements/work-chat: reportMention() is called through reportMentionAsync().");
}

/** @server */
export async function reportMentionAsync(mention: Mention): Promise<void> {
  if (hooks.onMention) {
    await hooks.onMention(mention);
  }
}

/* A person with the id in lower case, as the package compares ids. */
function person(user: ChatUser): ChatUser {
  return { id: user.id.toLowerCase(), name: user.name, photo: user.photo ?? null };
}
