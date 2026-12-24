import { db } from "@elements/app";

/** A conversation a person has something unread in, with its newest message. */
export interface UnreadConversation {
  kind: string;
  id: string;
  unread: number;
  unreadMentions: number;

  /** The newest message that is not deleted: who wrote it, its body and when. */
  lastUserId: string;
  lastBody: string;
  lastAt: Date;
}

/**
 * The conversations a person follows that have an unread message or an
 * unread mention, the one written in last first. It reads `limit` rows
 * after the first `offset`.
 *
 * @server
 */
export function listUnread(userId: string, limit: number, offset: number): UnreadConversation[] {
  return db.query<UnreadConversation>`
    select
      f.subjectKind as kind,
      f.subjectId as id,
      f.unread,
      f.unreadMentions,
      m.userId as lastUserId,
      m.body as lastBody,
      m.createdAt as lastAt
    from workChat.followers f
    join lateral (
      select
        id,
        userId,
        body,
        createdAt
      from workChat.messages
      where
        subjectKind = f.subjectKind
        and subjectId = f.subjectId
        and deletedAt is null
      order by
        createdAt desc,
        id desc
      limit 1
    ) m on true
    where
      f.userId = ${userId}
      and (f.unread > 0 or f.unreadMentions > 0)
    order by
      m.createdAt desc,
      m.id desc
    limit ${limit}
    offset ${offset}
  `.all();
}
