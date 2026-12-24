/** @test tx=false timeout=5m */

import { test, assert, equal, db } from "@elements/app";
import { configure } from "./configure";
import { deleteConversation, recordMessage } from "./messages";
import { ChatMessage, Subject, mentionToken } from "./models";
import { join, leave, presentIds, stay } from "./presence";
import { follow, recordRead } from "./unread";
import { ADA, BEN, CAM, PEOPLE, viewerAges, writeViewer } from "./test-data";

/*
 * Tests with real commits on separate database connections. This file's
 * tests are not wrapped in a transaction: each write here checks out its
 * own connection and commits, so several of them running at once are
 * sessions racing, as requests from several people are.
 *
 * A committed row is visible to every other test, so this file runs alone:
 * the test runner runs a file with the `tx=false` option while no other
 * test file is running. Each test writes on subjects with fixed ids of its
 * own and deletes them when it starts and when it ends.
 */

const RACE: Subject = { kind: "race", id: "99999999-9999-4999-8999-999999999991" };

const OTHER: Subject = { kind: "race", id: "99999999-9999-4999-8999-999999999992" };

const WRITERS = [ADA, BEN, CAM];

/* How many messages each writer sends in a race. */
const EACH = 12;

/* How many viewer rows a stopped machine left in the race for them. */
const STALE = 40;

function purge(): void {
  deleteConversation(RACE);
  deleteConversation(OTHER);
}

function setUp(): void {
  configure({}, {
    authorize: () => true,
    users: (ids) => PEOPLE.filter((person) => ids.includes(person.id)),
  });

  purge();
}

/* One write of a race: a message stored on its own connection. */
type Racer = () => ChatMessage | Promise<ChatMessage>;

/* What one racer did: the value it returned, or the error it threw. */
interface Outcome<T> {
  value?: T;
  error?: Error;
}

async function outcomeOf<T>(racer: () => T | Promise<T>): Promise<Outcome<T>> {
  try {
    return { value: await racer() };
  } catch (error) {
    return { error: error as Error };
  }
}

/* Runs racers at the same time, each on its own connection, and returns
   what each did. */
async function race<T>(racers: (() => T | Promise<T>)[]): Promise<Outcome<T>[]> {
  return await Promise.all(racers.map((racer) => outcomeOf(racer)));
}

function errorsOf<T>(outcomes: Outcome<T>[]): string[] {
  return outcomes.filter((outcome) => outcome.error).map((outcome) => String(outcome.error));
}

interface Held {
  userId: string;
  unread: number;
  unreadMentions: number;
  countedUnread: number;
  countedMentions: number;
}

/* Each follower's stored counts beside what the rows say they must be: the
   messages other people wrote after the follower last read, and the
   mentions of the follower after it. */
function held(of: Subject): Held[] {
  return db.query<Held>`
    select
      f.userId,
      f.unread,
      f.unreadMentions,
      (
        select count(*)::int
        from workChat.messages m
        where
          m.subjectKind = f.subjectKind
          and m.subjectId = f.subjectId
          and m.userId <> f.userId
          and m.deletedAt is null
          and m.createdAt > f.lastReadAt
      ) as countedUnread,
      (
        select count(*)::int
        from workChat.mentions n
        join workChat.messages m on m.id = n.messageId
        where
          m.subjectKind = f.subjectKind
          and m.subjectId = f.subjectId
          and n.userId = f.userId
          and n.createdAt > f.lastReadAt
      ) as countedMentions
    from workChat.followers f
    where
      f.subjectKind = ${of.kind}
      and f.subjectId = ${of.id}
    order by f.userId
  `.all();
}

function messagesOf(of: Subject): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from workChat.messages
    where
      subjectKind = ${of.kind}
      and subjectId = ${of.id}
  `.firstOrThrow().count;
}

test("concurrency", () => {
  test("messages three people send at once are all stored, and each person's unread count is exact", async () => {
    setUp();

    const racers: Racer[] = [];

    for (let index = 0; index < EACH; index += 1) {
      for (const writer of WRITERS) {
        racers.push(() => recordMessage({ subject: RACE, userId: writer.id, body: `${writer.name} ${index}` }));
      }
    }

    const outcomes = await race(racers);

    equal(errorsOf(outcomes), []);
    equal(messagesOf(RACE), EACH * WRITERS.length);

    const ids = new Set(outcomes.map((outcome) => outcome.value!.id));

    equal(ids.size, EACH * WRITERS.length);

    // Each writer became a follower at their own first message, so what is
    // unread for them is what the others wrote after that.
    const rows = held(RACE);

    equal(rows.length, WRITERS.length);

    for (const row of rows) {
      equal(row.unread, row.countedUnread, `the unread count of ${row.userId}`);
      assert(row.unread <= EACH * (WRITERS.length - 1), "nobody's own message is unread for them");
    }

    purge();
  });

  test("a follower who wrote nothing has every message of a race unread", async () => {
    setUp();

    follow(RACE, CAM.id);

    const racers: Racer[] = [];

    for (let index = 0; index < EACH; index += 1) {
      racers.push(() => recordMessage({ subject: RACE, userId: ADA.id, body: `Ada ${index}` }));
      racers.push(() => recordMessage({ subject: RACE, userId: BEN.id, body: `Ben ${index}, ${mentionToken(CAM.id)}` }));
    }

    equal(errorsOf(await race(racers)), []);

    const cam = held(RACE).find((row) => row.userId === CAM.id)!;

    equal(cam.unread, EACH * 2);
    equal(cam.unreadMentions, EACH);
    equal(cam.countedUnread, EACH * 2);
    equal(cam.countedMentions, EACH);

    purge();
  });

  test("people who are mentioned for the first time by messages sent at once each follow once", async () => {
    setUp();

    const racers: Racer[] = [];

    // Ada names Ben then Cam, and Ben names Cam then Ada: the same people
    // become followers from two sides at once.
    for (let index = 0; index < EACH; index += 1) {
      racers.push(() => recordMessage({
        subject: RACE,
        userId: ADA.id,
        body: `${mentionToken(BEN.id)} ${mentionToken(CAM.id)} ${index}`,
      }));

      racers.push(() => recordMessage({
        subject: RACE,
        userId: BEN.id,
        body: `${mentionToken(CAM.id)} ${mentionToken(ADA.id)} ${index}`,
      }));
    }

    equal(errorsOf(await race(racers)), []);

    const rows = held(RACE);

    equal(rows.map((row) => row.userId), [ADA.id, BEN.id, CAM.id]);

    for (const row of rows) {
      equal(row.unread, row.countedUnread, `the unread count of ${row.userId}`);
      equal(row.unreadMentions, row.countedMentions, `the mentions of ${row.userId}`);
    }

    equal(rows[2].unreadMentions, EACH * 2);

    purge();
  });

  test("marking read at once from several tabs leaves nothing unread, and one of them made the change", async () => {
    setUp();

    follow(RACE, CAM.id);

    for (let index = 0; index < 5; index += 1) {
      recordMessage({ subject: RACE, userId: ADA.id, body: `Ada ${index}, ${mentionToken(CAM.id)}` });
    }

    const outcomes = await race(Array.from({ length: 8 }, () => () => recordRead(RACE, CAM.id)));

    equal(errorsOf(outcomes), []);
    equal(outcomes.filter((outcome) => outcome.value === true).length, 1);

    const cam = held(RACE).find((row) => row.userId === CAM.id)!;

    equal([cam.unread, cam.unreadMentions], [0, 0]);

    purge();
  });

  test("marking read while messages arrive never loses a message that was not read", async () => {
    setUp();

    follow(RACE, CAM.id);
    follow(OTHER, CAM.id);

    const racers: (() => unknown)[] = [];

    for (let index = 0; index < EACH; index += 1) {
      racers.push(() => recordMessage({ subject: RACE, userId: ADA.id, body: `Ada ${index}` }));
      racers.push(() => recordRead(RACE, CAM.id));
      racers.push(() => recordMessage({ subject: OTHER, userId: BEN.id, body: `Ben ${index}` }));
    }

    equal(errorsOf(await race(racers)), []);
    equal(messagesOf(RACE), EACH);

    const cam = held(RACE).find((row) => row.userId === CAM.id)!;

    // A read and a message take turns, so the stored count is exactly the
    // messages written after the last read.
    equal(cam.unread, cam.countedUnread);
    assert(cam.unread <= EACH, "no message is counted twice");

    // Reading the other subject was never asked for, so all of it is unread.
    equal(held(OTHER).find((row) => row.userId === CAM.id)!.unread, EACH);

    // One more read, with nothing arriving, leaves nothing unread.
    recordRead(RACE, CAM.id);
    equal(held(RACE).find((row) => row.userId === CAM.id)!.unread, 0);

    purge();
  });

  test("two people deleting and editing one message at once leave it in one of the two states", async () => {
    setUp();

    follow(RACE, CAM.id);

    const sent = recordMessage({ subject: RACE, userId: ADA.id, body: "Contested." });

    const outcomes = await race([
      () => db.query`
        update workChat.messages
        set
          body = '',
          deletedAt = clock_timestamp()
        where
          id = ${sent.id}
          and deletedAt is null
      `,
      () => db.query`
        update workChat.messages
        set
          body = 'Edited.',
          editedAt = clock_timestamp()
        where
          id = ${sent.id}
          and deletedAt is null
      `,
    ]);

    equal(errorsOf(outcomes), []);

    const row = db.query<ChatMessage>`
      select
        body,
        deletedAt
      from workChat.messages
      where id = ${sent.id}
    `.firstOrThrow();

    assert(row.deletedAt !== null, "the delete is kept whichever came first");
    equal(row.body, "");

    const cam = held(RACE).find((each) => each.userId === CAM.id)!;

    equal(cam.unread, 0);

    purge();
  });

  test("pages that read and write the viewers of one subject at once delete its old rows and never wait for each other", async () => {
    setUp();

    // Rows a stopped machine left, and one row of an open page.
    for (let index = 0; index < STALE; index += 1) {
      writeViewer(`stale-${index}`, RACE, WRITERS[index % WRITERS.length].id, "1 hour");
    }

    writeViewer("open-page", RACE, CAM.id, "60 seconds");

    const racers: (() => unknown)[] = [];

    // Each read and each write deletes the same old rows. A page also joins
    // and leaves, and a page whose own row is old writes it again.
    for (let index = 0; index < EACH; index += 1) {
      racers.push(() => presentIds(RACE));
      racers.push(() => stay(`stale-${index}`, RACE, WRITERS[index % WRITERS.length].id));
      racers.push(() => join(`new-${index}`, RACE, ADA.id));
      racers.push(() => leave(`stale-${STALE - 1 - index}`, RACE));
    }

    equal(errorsOf(await race(racers)), []);

    // A race leaves an old row only when another connection held it, and
    // the next read deletes it.
    equal([...presentIds(RACE)].sort(), [ADA.id, BEN.id, CAM.id]);

    const rows = viewerAges(RACE);

    assert(rows.every((row) => row[2] <= 61), "no row older than the leave timeout is left");
    assert(rows.some((row) => row[0] === "open-page"), "the row of the open page is kept");

    for (let index = 0; index < EACH; index += 1) {
      assert(rows.some((row) => row[0] === `new-${index}`), `the page new-${index} is listed`);
    }

    purge();
  });
});
