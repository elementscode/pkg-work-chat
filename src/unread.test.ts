import { ForbiddenError, NotFoundError, ValidationError, test, assert, equal, db } from "@elements/app";
import { openChat } from "./chat";
import { listUnread } from "./inbox";
import { deleteConversation, recordMessage } from "./messages";
import { Follower, mentionToken } from "./models";
import { join, leave, presentIds, clearViewers } from "./presence";
import { chatUsers, keepViewing, markRead } from "./rpc";
import { follow, followers, recordRead, unfollow, unreadCounts, unreadTotal, watchUnread } from "./unread";
import {
  ADA,
  BEN,
  CAM,
  STRANGER,
  as,
  counts,
  refuses,
  send,
  setUp,
  subject,
  viewOf,
  viewerAges,
  viewerRows,
  writeViewer,
} from "./test-data";

/* The person the users hook does not name, as one who can see a subject. */
const DEE = { id: STRANGER, name: "Dee Okafor", photo: null };

/* What the triggers hold a person's counts to: the messages other people
   wrote since the person last read, and the mentions of the person since. */
function counted(of: { kind: string; id: string }, userId: string): { unread: number; unreadMentions: number } {
  return db.query<{ unread: number; unreadMentions: number }>`
    select
      (
        select count(*)::int
        from workChat.messages m
        where
          m.subjectKind = f.subjectKind
          and m.subjectId = f.subjectId
          and m.userId <> f.userId
          and m.deletedAt is null
          and m.createdAt > f.lastReadAt
      ) as unread,
      (
        select count(*)::int
        from workChat.mentions n
        join workChat.messages m on m.id = n.messageId
        where
          m.subjectKind = f.subjectKind
          and m.subjectId = f.subjectId
          and n.userId = f.userId
          and n.createdAt > f.lastReadAt
      ) as unreadMentions
    from workChat.followers f
    where
      f.userId = ${userId}
      and f.subjectKind = ${of.kind}
      and f.subjectId = ${of.id}
  `.firstOrThrow();
}

test("unread", () => {
  test("a person who writes follows the subject, with nothing unread", () => {
    setUp();

    const deal = subject();

    send(deal, "First.");

    equal(counts(deal, ADA), { unread: 0, unreadMentions: 0 });
    equal(counts(deal, BEN), null);
  });

  test("a message is unread for every follower but its author", () => {
    setUp();

    const deal = subject();

    follow(deal, BEN.id);
    follow(deal, CAM.id);
    send(deal, "One.");
    send(deal, "Two.");

    equal(counts(deal, ADA), { unread: 0, unreadMentions: 0 });
    equal(counts(deal, BEN), { unread: 2, unreadMentions: 0 });
    equal(counts(deal, CAM), { unread: 2, unreadMentions: 0 });
  });

  test("a mention makes the person a follower and counts once as a message and once as a mention", () => {
    setUp();

    const deal = subject();

    send(deal, `Ask ${mentionToken(BEN.id)}.`);

    equal(counts(deal, BEN), { unread: 1, unreadMentions: 1 });
    equal(counted(deal, BEN.id), { unread: 1, unreadMentions: 1 });
  });

  test("a message written before a person followed is not unread for them", () => {
    setUp();

    const deal = subject();

    send(deal, "Before.");
    follow(deal, BEN.id);
    send(deal, "After.");

    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });
    equal(counted(deal, BEN.id), { unread: 1, unreadMentions: 0 });
  });

  test("markRead clears the current user's counts on that subject only", () => {
    setUp();

    const first = subject();
    const second = subject();

    follow(first, BEN.id);
    follow(second, BEN.id);
    send(first, `Ask ${mentionToken(BEN.id)}.`);
    send(second, "Other deal.");

    as(BEN);
    markRead(first);

    equal(counts(first, BEN), { unread: 0, unreadMentions: 0 });
    equal(counts(second, BEN), { unread: 1, unreadMentions: 0 });
    equal(counted(first, BEN.id), { unread: 0, unreadMentions: 0 });
  });

  test("recordRead answers whether a count changed, and writes nothing for a person who does not follow", () => {
    setUp();

    const deal = subject();

    follow(deal, BEN.id);
    send(deal, "One.");

    equal(recordRead(deal, BEN.id), true);
    equal(recordRead(deal, BEN.id), false);
    equal(recordRead(deal, CAM.id), false);
    equal(counts(deal, CAM), null);
  });

  test("a deleted message is no longer unread, and its mention is no longer unread", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);

    follow(deal, CAM.id);

    const sent = view.insert({ body: `Ask ${mentionToken(BEN.id)}.` });

    view.insert({ body: "And this stays." });
    view.update({ ...sent, body: "", deletedAt: new Date() });

    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });
    equal(counts(deal, CAM), { unread: 1, unreadMentions: 0 });
    equal(counted(deal, BEN.id), { unread: 1, unreadMentions: 0 });
  });

  test("deleting a message a person has read leaves their count alone", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);

    follow(deal, BEN.id);

    const sent = view.insert({ body: "Read, then deleted." });

    recordRead(deal, BEN.id);
    view.insert({ body: "Unread." });
    view.update({ ...sent, body: "", deletedAt: new Date() });

    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });
  });

  test("an edit that adds a mention counts as a mention and not as a message", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: "Ask someone." });

    view.update({ ...sent, body: `Ask ${mentionToken(BEN.id)}.` });

    equal(counts(deal, BEN), { unread: 0, unreadMentions: 1 });

    view.update({ ...sent, body: "Ask nobody." });

    equal(counts(deal, BEN), { unread: 0, unreadMentions: 0 });
  });

  test("unreadCounts answers for many subjects in the order asked, with zeros for the rest", () => {
    setUp();

    const first = subject();
    const second = subject("invoice");
    const third = subject();

    follow(first, BEN.id);
    follow(second, BEN.id);
    send(first, "One.");
    send(first, `Two, ${mentionToken(BEN.id)}.`);
    send(second, "Three.");

    equal(unreadCounts(BEN.id, [third, second, first]), [
      { kind: third.kind, id: third.id, unread: 0, unreadMentions: 0 },
      { kind: second.kind, id: second.id, unread: 1, unreadMentions: 0 },
      { kind: first.kind, id: first.id, unread: 2, unreadMentions: 1 },
    ]);

    equal(unreadCounts(BEN.id, []), []);
    refuses(() => unreadCounts("ben", [first]), ValidationError);
  });

  test("unreadTotal sums a person's subjects", () => {
    setUp({ mentionable: () => [ADA, DEE] });

    const before = unreadTotal(STRANGER);
    const first = subject();
    const second = subject();

    follow(first, STRANGER);
    follow(second, STRANGER);
    send(first, "One.");
    send(second, "Two.");
    send(second, "Three.");

    equal(unreadTotal(STRANGER).unread - before.unread, 3);
  });

  test("unfollow ends a person's count, and following twice keeps it", () => {
    setUp();

    const deal = subject();

    follow(deal, BEN.id);
    send(deal, "One.");
    follow(deal, BEN.id);

    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });

    unfollow(deal, BEN.id);

    equal(counts(deal, BEN), null);
  });

  test("watchUnread holds the current user's subjects with something unread, and no one else's", () => {
    setUp();

    const unread = subject();
    const read = subject();

    follow(unread, BEN.id);
    follow(read, BEN.id);
    follow(unread, CAM.id);
    send(unread, "One.");
    send(read, "Two.");
    recordRead(read, BEN.id);

    as(BEN);

    const rows = watchUnread().filter((row) => row.subjectId === unread.id || row.subjectId === read.id);

    equal(rows.map((row) => [row.userId, row.subjectId, row.unread]), [[BEN.id, unread.id, 1]]);
  });

  test("a person the app removes from a subject mid-session is sent no more of its unread counts", () => {
    const deal = subject();
    const other = subject();
    let members = [ADA, BEN, CAM];
    let me = ADA.id;

    // An app that decides by the record: the members of the deal read it,
    // and they are the people its mentionable hook returns for it. Everyone
    // reads the other record.
    const hooks = {
      mentionable: (about: { id: string }) => (about.id === deal.id ? members : [ADA, BEN, CAM]),
      authorize: (action: unknown, about: { id: string } | null) => {
        return about === null || about.id !== deal.id || members.some((member) => member.id === me);
      },
    };

    setUp({ ...hooks, currentUserId: () => me });

    follow(deal, BEN.id);
    follow(deal, CAM.id);
    follow(other, BEN.id);
    send(deal, "Before.");
    send(other, "Elsewhere.");

    // Ben's page opens its view of his counts.
    me = BEN.id;

    const view = watchUnread();
    const sentTo = () => db.query<Follower>(followers.config.select!({ userId: BEN.id })).all().map((row) => row.subjectId);

    equal(view.filter((row) => row.subjectId === deal.id).map((row) => row.unread), [1]);

    // The app takes Ben off the record while his page is open, and Ada writes again.
    members = [ADA, CAM];
    me = ADA.id;
    send(deal, "After Ben was removed.");

    equal(counts(deal, BEN), null, "his count of the subject is gone, so the message was not counted for him");
    equal(counts(deal, CAM), { unread: 2, unreadMentions: 0 }, "a member's count goes on");
    assert(!sentTo().includes(deal.id), "the select that reads each row sent to his view returns none of the subject");
    assert(sentTo().includes(other.id), "and still returns his other subject");

    // A message stored by the app's own code is the same.
    follow(deal, BEN.id);
    recordMessage({ subject: deal, userId: CAM.id, body: "From a job." });
    equal(counts(deal, BEN), null);

    // With no mentionable hook the package does not know who can see the
    // subject, so the count stays until his next page asks about it.
    setUp({ authorize: hooks.authorize, mentionable: undefined, currentUserId: () => me });
    follow(deal, BEN.id);
    send(deal, "Counted.");
    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });

    me = BEN.id;

    const next = watchUnread();

    equal(next.filter((row) => row.subjectId === deal.id), [], "the page that asks is given no row of it");
    equal(counts(deal, BEN), null, "and he follows it no more");
    assert(next.some((row) => row.subjectId === other.id), "his other subject is still counted");
  });

  test("nothing is written through a view of unread rows", () => {
    setUp();

    const deal = subject();

    follow(deal, BEN.id);
    send(deal, "One.");
    as(BEN);

    const view = watchUnread();
    const row = view.find((each) => each.subjectId === deal.id)!;

    refuses(() => view.update({ ...row, unread: 0 }), Error);
    refuses(() => view.delete(row), Error);
    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });
  });

  test("a person cannot add, change, remove or mark read another person's unread row", () => {
    setUp();

    const deal = subject();

    follow(deal, ADA.id);
    follow(deal, BEN.id);
    recordMessage({ subject: deal, userId: CAM.id, body: "Unread for both." });

    const bens = db.query<Follower>`
      select
        id,
        userId,
        subjectKind,
        subjectId,
        lastReadAt,
        unread,
        unreadMentions
      from workChat.followers
      where
        userId = ${BEN.id}
        and subjectId = ${deal.id}
    `.firstOrThrow();

    // Ada's view is of her own rows. She sends Ben's row under her own id.
    const view = watchUnread();
    const forged = { ...bens, userId: ADA.id, unread: 0, unreadMentions: 0 };

    refuses(() => view.update(forged), ForbiddenError);
    refuses(() => view.delete(forged), ForbiddenError);
    refuses(() => view.insert({ subjectKind: deal.kind, subjectId: deal.id, unread: 0, unreadMentions: 0 }), ForbiddenError);

    markRead(deal);

    equal(counts(deal, ADA), { unread: 0, unreadMentions: 0 });
    equal(counts(deal, BEN), { unread: 1, unreadMentions: 0 });
    equal(db.query`select 1 from workChat.followers where id = ${bens.id} and userId = ${BEN.id}`.empty(), false);
  });

  test("openChat gives the newest messages, the people they name, and when the reader last read", () => {
    setUp();

    const deal = subject();

    follow(deal, BEN.id);
    recordMessage({ subject: deal, userId: STRANGER, body: "From someone the app does not know." });
    send(deal, `Ask ${mentionToken(CAM.id)}.`);

    as(BEN);

    const chat = openChat(deal);

    equal(chat.me, BEN.id);
    equal(chat.messages.length, 2);
    equal(chat.canPost, true);
    equal(chat.unreadSince !== null, true);
    equal(chat.people.map((person) => person.name).sort(), ["Ada Park", "Ben Ortiz", "Cam Reyes"]);

    as(ADA);
    equal(openChat(deal).unreadSince, null);
  });

  test("chatUsers names the people asked for, and refuses a list with what is not an id", () => {
    setUp();

    equal(chatUsers(subject(), [BEN.id, STRANGER]).map((person) => person.name), ["Ben Ortiz"]);
    refuses(() => chatUsers(subject(), [BEN.id, "nobody", STRANGER]), ValidationError);
  });

  test("chatUsers names only the people its subject shows, and leaves any other id out", () => {
    const mine = subject();
    const theirs = subject();

    setUp({
      authorize: (action, about) => about === null || about.id === mine.id,
      mentionable: () => [ADA],
    });

    // Ben wrote on Ada's subject. Cam wrote on the other one only, and the
    // stranger appears on no subject.
    recordMessage({ subject: mine, userId: BEN.id, body: "Ben, on Ada's deal." });
    recordMessage({ subject: theirs, userId: CAM.id, body: "Cam, on the other deal." });

    equal(chatUsers(mine, [BEN.id, CAM.id, STRANGER]).map((person) => person.name), ["Ben Ortiz"]);
    equal(chatUsers(mine, [CAM.id]), []);
    equal(chatUsers(mine, [ADA.id]).map((person) => person.name), ["Ada Park"]);
    refuses(() => chatUsers(theirs, [CAM.id]), ForbiddenError);

    // A person viewing the subject, or mentioned on it, is one it shows.
    writeViewer(`viewer-${mine.id}`, mine, CAM.id, "1 second");

    equal(chatUsers(mine, [CAM.id]).map((person) => person.name), ["Cam Reyes"]);

    db.query`
      delete from workChat.viewers
      where subjectId = ${mine.id}
    `;

    equal(chatUsers(mine, [CAM.id]), []);
    recordMessage({ subject: mine, userId: BEN.id, body: `Ask ${mentionToken(CAM.id)}.` });

    equal(chatUsers(mine, [CAM.id]).map((person) => person.name), ["Cam Reyes"]);
  });

  test("listUnread lists a person's unread conversations, the one written in last first", () => {
    setUp({ mentionable: () => [ADA, DEE] });

    const first = subject();
    const second = subject();
    const quiet = subject();

    for (const each of [first, second, quiet]) {
      follow(each, STRANGER);
    }

    send(first, "Older.");
    send(second, "Newer.");

    const mine = listUnread(STRANGER, 50, 0).filter((row) => [first.id, second.id, quiet.id].includes(row.id));

    equal(mine.map((row) => [row.id, row.unread, row.lastBody]), [
      [second.id, 1, "Newer."],
      [first.id, 1, "Older."],
    ]);

    equal(listUnread(STRANGER, 1, 1).length, 1);
  });

  test("the people viewing a subject are listed once each, the first to arrive first", () => {
    setUp();

    const deal = subject();
    const other = subject();

    join("page-1", deal, ADA.id);
    join("page-2", deal, BEN.id);
    join("page-3", deal, ADA.id);
    join("page-4", other, CAM.id);

    equal(presentIds(deal), [ADA.id, BEN.id]);

    leave("page-1", deal);
    equal(presentIds(deal), [ADA.id, BEN.id]);

    leave("page-3", deal);
    equal(presentIds(deal), [BEN.id]);
    equal(presentIds(other), [CAM.id]);
  });

  test("a viewer row older than the leave timeout is not counted, and the next read deletes it", () => {
    setUp();

    const deal = subject();
    const other = subject();

    join("page-7", deal, ADA.id);
    writeViewer("page-8", deal, BEN.id, "91 seconds");
    writeViewer("page-9", deal, CAM.id, "60 seconds");
    writeViewer("page-10", other, BEN.id, "1 hour");

    equal(viewerRows(deal), ["page-7", "page-8", "page-9"]);
    equal(presentIds(deal), [CAM.id, ADA.id]);
    equal(viewerRows(deal), ["page-7", "page-9"]);

    // A read of one subject deletes no row of another.
    equal(viewerRows(other), ["page-10"]);
    equal(openChat(other).present, []);
    equal(viewerRows(other), []);
  });

  test("keepViewing lists a person whose row was deleted, and writes no row of another person", () => {
    setUp();

    const deal = subject();

    writeViewer("page-11", deal, ADA.id, "1 hour");
    writeViewer("page-12", deal, BEN.id, "60 seconds");
    equal(presentIds(deal), [BEN.id]);

    keepViewing(deal, "page-11");
    equal(presentIds(deal), [BEN.id, ADA.id]);

    // Ada is the current user. Ben's row keeps its time and its person.
    keepViewing(deal, "page-12");
    equal(viewerAges(deal), [["page-11", ADA.id, 0], ["page-12", BEN.id, 60]]);

    refuses(() => keepViewing(deal, ""), NotFoundError);
    equal(viewerRows(deal), ["page-11", "page-12"]);
  });

  test("clearViewers removes the rows of this machine, and deleteConversation the rows of its subject", () => {
    setUp();

    const deal = subject();
    const other = subject();

    join("page-5", deal, ADA.id);
    join("page-6", other, BEN.id);
    deleteConversation(deal);

    equal(presentIds(deal), []);
    equal(presentIds(other), [BEN.id]);

    clearViewers();
    equal(presentIds(other), []);
  });
});
