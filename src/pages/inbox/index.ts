import { Request, Response } from "@elements/app";
import { authorize, currentUser, subjectTitles, usersOf } from "../../configure";
import { listUnread } from "../../inbox";
import { WorkChatAction, mentionedIds, pageNumber, plainText, userName } from "../../models";

/** How many conversations one page of the inbox shows. */
export const INBOX_PAGE_SIZE = 50;

/** One conversation of the inbox. */
export interface InboxRow {
  kind: string;
  id: string;

  /** The record's name, from the app's `subjects` hook. */
  title: string;
  unread: number;
  unreadMentions: number;

  /** The newest message: who wrote it, its text with names for mentions, and when. */
  lastBy: string;

  /** Whether the current user wrote the newest message. */
  lastByMe: boolean;
  lastText: string;
  lastAt: Date;
}

/** What the inbox shows. title is the page's title, for the app's <title>. */
export interface InboxData {
  title: string;
  rows: InboxRow[];

  /** The page, counted from 1. */
  page: number;

  /** Whether there are conversations after this page. */
  hasNext: boolean;
}

/**
 * The addresses the inbox links to. The app's page passes them to the
 * template as `links`.
 */
export interface InboxLinks {
  /** The page of the record a conversation is about, by its kind and id. */
  subject: (kind: string, id: string) => string;
}

/**
 * Loads the inbox of the current user: the conversations they follow with
 * a message or a mention they have not read, the one written in last
 * first. A conversation is listed when the app's `subjects` hook names its
 * record. `page` in the query is the page. It has a route's signature, so
 * an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InboxData {
  authorize(WorkChatAction.Read, null);

  const me = currentUser();
  const page = pageNumber(req.query?.page);
  const found = listUnread(me, INBOX_PAGE_SIZE + 1, (page - 1) * INBOX_PAGE_SIZE);
  const shown = found.slice(0, INBOX_PAGE_SIZE);
  const titles = subjectTitles(shown.map((row) => ({ kind: row.kind, id: row.id })));
  const people = usersOf([...new Set(shown.flatMap((row) => [row.lastUserId, ...mentionedIds(row.lastBody)]))]);
  const rows: InboxRow[] = [];

  for (const row of shown) {
    const named = titles.find((each) => each.kind === row.kind && each.id.toLowerCase() === row.id);

    if (named) {
      rows.push({
        kind: row.kind,
        id: row.id,
        title: named.title,
        unread: row.unread,
        unreadMentions: row.unreadMentions,
        lastBy: userName(people, row.lastUserId),
        lastByMe: row.lastUserId === me,
        lastText: plainText(row.lastBody, people),
        lastAt: row.lastAt,
      });
    }
  }

  return {
    title: "Inbox",
    rows,
    page,
    hasNext: found.length > INBOX_PAGE_SIZE,
  };
}
