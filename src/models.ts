/* The types of the package, and the functions that only compute from their
   arguments. Browser code imports this file, so nothing here reads the
   database. */

/** What a person can do in a conversation. The app's authorize hook is asked for each. */
export enum WorkChatAction {
  /** Open a subject's conversation and receive its messages, and open the inbox. */
  Read,

  /** Write a message on a subject, and change or delete one's own. */
  Post,

  /** Delete a message another person wrote. */
  Moderate,
}

/**
 * The record a conversation is about. kind is a word the app chooses, such
 * as "deal" or "invoice": lower case letters, digits and dashes, at most 40.
 * id is the record's id in the app's own table, a UUID.
 */
export interface Subject {
  kind: string;
  id: string;
}

/** A person as the chat shows them. photo is the address of a picture, or nothing for initials. */
export interface ChatUser {
  id: string;
  name: string;
  photo?: string | null;
}

/** A subject with the name the inbox shows for it, such as "Harbor Dental renewal". */
export interface SubjectTitle {
  kind: string;
  id: string;
  title: string;
}

/** One message of workChat.messages. */
export interface ChatMessage {
  id: string;
  createdAt: Date;
  subjectKind: string;
  subjectId: string;

  /** The person who wrote it. */
  userId: string;

  /** The text, with each mention as `<@` and a user id and `>`. Empty once deleted. */
  body: string;

  /** When the author last changed the text, or null. */
  editedAt: Date | null;

  /** When the message was deleted, or null. */
  deletedAt: Date | null;
}

/** One row of workChat.followers: a person, a subject, and what the person has not read. */
export interface Follower {
  id: string;
  userId: string;
  subjectKind: string;
  subjectId: string;
  lastReadAt: Date;

  /** Messages other people wrote since lastReadAt. */
  unread: number;

  /** Messages since lastReadAt that name this person. */
  unreadMentions: number;
}

/** What a person has not read on one subject. */
export interface UnreadCount {
  kind: string;
  id: string;
  unread: number;
  unreadMentions: number;
}

/**
 * What the pages of one subject are told while they are open. present is
 * the ids of the people viewing now, sent when one arrives or leaves.
 * typing is the id of a person who is writing, sent while they type.
 */
export interface ChatSignal {
  subjectKind: string;
  subjectId: string;
  present?: string[];
  typing?: string;
}

/** What the onMessage hook is given: a message that was just stored. */
export interface PostedMessage {
  subject: Subject;
  messageId: string;

  /** The person who wrote it. */
  userId: string;

  /** The text with each mention written as @ and the person's name. */
  text: string;
  createdAt: Date;
}

/** What the onMention hook is given: one person a new or edited message names. */
export interface Mention {
  subject: Subject;
  messageId: string;

  /** The person the message names. */
  mentionedUserId: string;

  /** The person who wrote the message. */
  byUserId: string;

  /** The text with each mention written as @ and the person's name. */
  text: string;
}

/** The most characters a message holds. */
export const MESSAGE_LIMIT = 4000;

/** The most messages one person can write in a minute. */
export const MESSAGES_A_MINUTE = 30;

/** How many messages the chat reads at a time. */
export const CHAT_PAGE_SIZE = 50;

/** Two messages of one person this close together are drawn under one name. */
export const RUN_MILLISECONDS = 5 * 60 * 1000;

const ID_SHAPE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const ID = new RegExp(`^${ID_SHAPE}$`);

const KIND = /^[a-z][a-z0-9-]{0,39}$/;

/** Whether a value is the text of a row id as the database writes it: a UUID in lower case, with nothing around it. */
export function isId(text: unknown): text is string {
  return typeof text === "string" && ID.test(text);
}

/** Whether a value is a subject: a kind of the allowed letters and an id. */
export function isSubject(value: unknown): value is Subject {
  const subject = value as Subject | null;

  return (
    typeof subject === "object" &&
    subject !== null &&
    typeof subject.kind === "string" &&
    KIND.test(subject.kind) &&
    isId(subject.id)
  );
}

/** How a mention of a person is written in a message's body. */
export function mentionToken(userId: string): string {
  return `<@${userId.toLowerCase()}>`;
}

/** The ids of the people a body mentions, each once, in the order they first appear. */
export function mentionedIds(body: string): string[] {
  const ids: string[] = [];

  for (const hit of body.matchAll(new RegExp(`<@(${ID_SHAPE})>`, "gi"))) {
    const id = hit[1].toLowerCase();

    if (!ids.includes(id)) {
      ids.push(id);
    }
  }

  return ids;
}

/** The name of a person among the people given, or "Someone" for an id that is not among them. */
export function userName(people: ChatUser[], id: string): string {
  return people.find((person) => person.id === id)?.name ?? "Someone";
}

/** One piece of a message's text as the chat draws it. */
export interface BodyPart {
  kind: "text" | "link" | "mention";

  /** What is shown: the text, the address, or @ and the person's name. */
  text: string;

  /** The address of a link. Empty for the other kinds. */
  href: string;

  /** The id of the person a mention names. Empty for the other kinds. */
  userId: string;
}

/* A mention, or an address that starts with http:// or https://. An address
   ends before white space, a quote or an angle bracket. */
const PART = new RegExp(`<@(${ID_SHAPE})>|(https?:\\/\\/[^\\s<>"']+)`, "gi");

/* Punctuation that ends a sentence and is not part of the address before it. */
const TRAILING = /[.,;:!?)\]]+$/;

function part(kind: BodyPart["kind"], text: string, href: string = "", userId: string = ""): BodyPart {
  return { kind, text, href, userId };
}

/**
 * A body as the pieces the chat draws: plain text, links and mentions. The
 * template writes each piece as text, so nothing a person typed is ever read
 * as HTML. Only an address that starts with http:// or https:// becomes a
 * link.
 */
export function bodyParts(body: string, people: ChatUser[]): BodyPart[] {
  const parts: BodyPart[] = [];
  let at = 0;

  for (const hit of body.matchAll(PART)) {
    const start = hit.index ?? 0;

    if (start > at) {
      parts.push(part("text", body.slice(at, start)));
    }

    if (hit[1]) {
      const id = hit[1].toLowerCase();

      parts.push(part("mention", `@${userName(people, id)}`, "", id));
      at = start + hit[0].length;
    } else {
      const address = hit[2].replace(TRAILING, "");

      parts.push(part("link", address, address));
      at = start + address.length;
    }
  }

  if (at < body.length) {
    parts.push(part("text", body.slice(at)));
  }

  return parts;
}

/** A body with each mention written as @ and the person's name, for a notification or a list. */
export function plainText(body: string, people: ChatUser[]): string {
  return bodyParts(body, people)
    .map((each) => each.text)
    .join("");
}

/** A person picked from the mention list while writing: the id their name stands for. */
export interface PickedMention {
  id: string;
  name: string;
}

/**
 * What is stored for a typed draft: each `@Name` of a picked person becomes
 * the mention of that person's id. A longer name is replaced first, so
 * "@Ana Ruiz" is never taken for "@Ana".
 */
export function draftToBody(draft: string, picked: PickedMention[]): string {
  let body = draft;

  for (const person of [...picked].sort((a, b) => b.name.length - a.name.length)) {
    body = body.split(`@${person.name}`).join(mentionToken(person.id));
  }

  return body.trim();
}

/** A body as its author edits it: each mention written as @ and the person's name. */
export function bodyToDraft(body: string, people: ChatUser[]): string {
  return plainText(body, people);
}

/** The people a body mentions, as the picks a draft of it starts with. */
export function picksOf(body: string, people: ChatUser[]): PickedMention[] {
  return mentionedIds(body).map((id) => ({ id, name: userName(people, id) }));
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** The day of an instant as a heading: Today, Yesterday, or a date such as "Mon, Dec 21". */
export function dayLabel(at: Date, now: Date = new Date()): string {
  if (sameDay(at, now)) {
    return "Today";
  }

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

  if (sameDay(at, yesterday)) {
    return "Yesterday";
  }

  return at.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: at.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** The time of day of an instant, such as "3:42 PM". */
export function timeLabel(at: Date): string {
  return at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** When something happened, for a list: the time today, else the day. */
export function whenLabel(at: Date, now: Date = new Date()): string {
  return sameDay(at, now) ? timeLabel(at) : dayLabel(at, now);
}

/** One message as the chat draws it, with what the message before it decides. */
export interface ChatLine {
  id: string;
  message: ChatMessage;

  /** The day heading over the message. Empty unless it is the first of its day. */
  day: string;

  /** Whether the author's name is drawn: false joins it to the message above. */
  startsRun: boolean;

  /** Whether it is the first message the reader had not read when the page opened. */
  startsNew: boolean;
}

/**
 * The messages, oldest first, as lines. A message is joined to the one
 * above when the same person wrote both within five minutes on one day. The
 * line over the first message another person wrote after lastReadAt is
 * marked new.
 */
export function chatLines(
  messages: Iterable<ChatMessage>,
  me: string,
  lastReadAt: Date | null,
  now: Date = new Date(),
): ChatLine[] {
  const sorted = [...messages].sort((a, b) => +a.createdAt - +b.createdAt || (a.id < b.id ? -1 : 1));
  const lines: ChatLine[] = [];
  let before: ChatMessage | undefined;
  let markedNew = false;

  for (const message of sorted) {
    const startsDay = before === undefined || !sameDay(before.createdAt, message.createdAt);

    const startsNew: boolean =
      !markedNew &&
      lastReadAt !== null &&
      message.userId !== me &&
      message.deletedAt === null &&
      +message.createdAt > +lastReadAt;

    markedNew = markedNew || startsNew;

    lines.push({
      id: message.id,
      message,
      day: startsDay ? dayLabel(message.createdAt, now) : "",
      startsNew,
      startsRun:
        startsDay ||
        startsNew ||
        before === undefined ||
        before.userId !== message.userId ||
        +message.createdAt - +before.createdAt > RUN_MILLISECONDS,
    });

    before = message;
  }

  return lines;
}

/** What a set of follower rows says is unread on one subject, or over every subject with none given. */
export function unreadOf(followers: Iterable<Follower>, subject: Subject | null = null): UnreadCount {
  const count: UnreadCount = { kind: subject?.kind ?? "", id: subject?.id ?? "", unread: 0, unreadMentions: 0 };

  for (const row of followers) {
    if (subject === null || (row.subjectKind === subject.kind && row.subjectId === subject.id)) {
      count.unread += row.unread;
      count.unreadMentions += row.unreadMentions;
    }
  }

  return count;
}

/** A count as a badge shows it: the number, or "99+" past 99. */
export function countLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** "1 new message" or "3 new messages". */
export function newMessagesLabel(count: number): string {
  return count === 1 ? "1 new message" : `${count} new messages`;
}

/** Who is typing, as a sentence: "Ana is typing", "Ana and Ben are typing", "Several people are typing". */
export function typingLabel(names: string[]): string {
  if (names.length === 0) {
    return "";
  }

  if (names.length === 1) {
    return `${names[0]} is typing`;
  }

  if (names.length === 2) {
    return `${names[0]} and ${names[1]} are typing`;
  }

  return "Several people are typing";
}

/** The page of a list a query string names, counted from 1. Anything else is page 1. */
export function pageNumber(text: unknown): number {
  const page = Number(text);

  return Number.isInteger(page) && page >= 1 ? page : 1;
}
