import { ForbiddenError, NotFoundError, ValidationError, test, assert, equal, db } from "@elements/app";
import { deleteConversation, recordMessage } from "./messages";
import { MESSAGES_A_MINUTE, MESSAGE_LIMIT, Mention, PostedMessage, WorkChatAction, mentionToken } from "./models";
import { ADA, BEN, CAM, STRANGER, as, counts, refuses, send, setUp, stored, subject, viewOf } from "./test-data";

test("messages", () => {
  test("a message sent through a view is stored as the current user's", () => {
    setUp();

    const deal = subject();
    const sent = send(deal, "  The contract is signed.\nSecond line.  ");
    const row = stored(sent.id);

    equal(row.userId, ADA.id);
    equal(row.body, "The contract is signed.\nSecond line.");
    equal(row.subjectKind, deal.kind);
    equal(row.subjectId, deal.id);
    equal(row.editedAt, null);
    equal(row.deletedAt, null);
  });

  test("a view holds the messages of its own subject only", () => {
    setUp();

    const first = subject();
    const second = subject("invoice");

    send(first, "About the deal.");
    send(second, "About the invoice.");

    equal(viewOf(first).map((message) => message.body), ["About the deal."]);
    equal(viewOf(second).map((message) => message.body), ["About the invoice."]);
  });

  test("a view reads fifty messages, the newest first, and more() reads the fifty before them", () => {
    setUp();

    const deal = subject();

    for (let index = 1; index <= 120; index += 1) {
      recordMessage({ subject: deal, userId: ADA.id, body: `Message ${index}` });
    }

    const view = viewOf(deal);

    equal(view.length, 50);
    equal(view.at(0)?.body, "Message 120");
    equal(view.hasMore, true);

    view.more();

    equal(view.length, 100);
    equal(view.at(99)?.body, "Message 21");

    view.more();

    equal(view.length, 120);
    equal(view.hasMore, false);
  });

  test("a message with no text, or with more than the limit, is refused", () => {
    setUp();

    const deal = subject();

    refuses(() => send(deal, "   \n "), ValidationError);
    refuses(() => send(deal, "x".repeat(MESSAGE_LIMIT + 1)), ValidationError);
    equal(send(deal, "x".repeat(MESSAGE_LIMIT)).body.length, MESSAGE_LIMIT);
  });

  test("a subject needs a kind of the allowed letters and an id that is a UUID", () => {
    setUp();

    refuses(() => recordMessage({ subject: { kind: "Deal", id: ADA.id }, userId: ADA.id, body: "x" }), ValidationError);
    refuses(() => recordMessage({ subject: { kind: "deal", id: "42" }, userId: ADA.id, body: "x" }), ValidationError);
    refuses(() => recordMessage({ subject: subject(), userId: "ada", body: "x" }), ValidationError);
  });

  test("a person who sent the limit in the last minute is refused the next message", () => {
    setUp();

    const deal = subject();

    for (let index = 0; index < MESSAGES_A_MINUTE; index += 1) {
      send(deal, `Message ${index}`);
    }

    refuses(() => send(deal, "One too many."), ValidationError);

    // Another person is not held by Ada's pace.
    as(BEN);
    equal(send(deal, "Ben can still write.").userId, BEN.id);
  });

  test("an author edits their own message, and it is marked edited", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: "Frist draft." });
    const edited = view.update({ ...sent, body: "First draft." });

    equal(edited.body, "First draft.");
    assert(stored(sent.id).editedAt !== null, "editedAt is set");
  });

  test("an edit that changes nothing does not mark the message edited", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: "Same." });

    view.update({ ...sent, body: "Same." });

    equal(stored(sent.id).editedAt, null);
  });

  test("nobody edits another person's message", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: "Ada wrote this." });

    as(BEN);
    refuses(() => view.update({ ...sent, body: "Ben changed this." }), ForbiddenError);
    equal(stored(sent.id).body, "Ada wrote this.");
  });

  test("a deleted message keeps its row and loses its text and its mentions", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: `Call ${mentionToken(BEN.id)} first.` });
    const deleted = view.update({ ...sent, body: "", deletedAt: new Date() });

    equal(deleted.body, "");
    assert(stored(sent.id).deletedAt !== null, "deletedAt is set");

    equal(db.query`select 1 from workChat.mentions where messageId = ${sent.id}`.empty(), true);
  });

  test("a deleted message cannot be edited", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: "Soon gone." });

    view.update({ ...sent, body: "", deletedAt: new Date() });

    refuses(() => view.update({ ...sent, body: "Back again." }), ForbiddenError);
  });

  test("a row is never removed through a view", () => {
    setUp();

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: "Stays." });

    refuses(() => view.delete(sent), ForbiddenError);
    equal(stored(sent.id).body, "Stays.");
  });

  test("a view of one subject cannot change a message of another", () => {
    setUp();

    const first = subject();
    const second = subject();
    const sent = send(first, "On the first deal.");
    const other = viewOf(second);

    refuses(
      () => other.update({ ...sent, subjectKind: second.kind, subjectId: second.id, body: "Moved." }),
      NotFoundError,
    );

    equal(stored(sent.id).body, "On the first deal.");
  });

  test("a person allowed one subject cannot edit or delete a message of another through their own view", () => {
    const mine = subject();
    const theirs = subject();

    setUp({ authorize: (action, about) => about === null || about.id === mine.id });

    // One message of the other subject is Ben's and one is Ada's own, so
    // being the author is not what refuses her.
    const bens = recordMessage({ subject: theirs, userId: BEN.id, body: "Ben, on the other deal." });
    const adas = recordMessage({ subject: theirs, userId: ADA.id, body: "Ada, on the other deal." });
    const view = viewOf(mine);

    for (const message of [bens, adas]) {
      const before = stored(message.id);
      const forged = { ...message, subjectKind: mine.kind, subjectId: mine.id };

      refuses(() => view.update({ ...forged, body: "Moved." }), NotFoundError);
      refuses(() => view.update({ ...forged, body: "", deletedAt: new Date() }), NotFoundError);
      refuses(() => view.delete(forged), ForbiddenError);
      equal(stored(message.id), before);
    }

    equal(viewOf(mine).length, 0);
  });

  test("a person without Moderate cannot edit or delete another person's message on the same subject", () => {
    setUp({ authorize: (action) => action !== WorkChatAction.Moderate });

    const deal = subject();
    const bens = recordMessage({ subject: deal, userId: BEN.id, body: "Ben wrote this." });
    const before = stored(bens.id);
    const view = viewOf(deal);

    refuses(() => view.update({ ...bens, body: "Ada's words." }), ForbiddenError);
    refuses(() => view.update({ ...bens, body: "", deletedAt: new Date() }), ForbiddenError);
    refuses(() => view.update({ ...bens, userId: ADA.id, body: "", deletedAt: new Date() }), ForbiddenError);
    refuses(() => view.delete(bens), ForbiddenError);
    equal(stored(bens.id), before);
  });

  test("a message for a subject the person cannot read stores no message, no mention and no follower", () => {
    const mine = subject();
    const theirs = subject();
    const told: Mention[] = [];

    setUp({
      authorize: (action, about) => about === null || about.id === mine.id,
      onMention: (mention) => {
        told.push(mention);
      },
    });

    const body = `Ask ${mentionToken(BEN.id)}.`;

    refuses(() => viewOf(theirs).insert({ body }), ForbiddenError);
    refuses(() => viewOf(mine).insert({ body, subjectKind: theirs.kind, subjectId: theirs.id }), Error);

    equal(db.query`select 1 from workChat.messages where subjectId = ${theirs.id}`.empty(), true);
    equal(db.query`select 1 from workChat.followers where subjectId = ${theirs.id}`.empty(), true);

    const mentions = db.query`
      select 1
      from workChat.mentions n
      join workChat.messages m on m.id = n.messageId
      where m.subjectId = ${theirs.id}
    `;

    equal(mentions.empty(), true);
    equal(told.length, 0);
    equal(counts(theirs, BEN), null);
  });

  test("a mention is stored as a row that names the person, and the hook is told once", () => {
    const told: Mention[] = [];

    setUp({
      onMention: (mention) => {
        told.push(mention);
      },
    });

    const deal = subject();
    const body = `${mentionToken(BEN.id)} and again ${mentionToken(BEN.id)}, can you call them?`;
    const sent = send(deal, body);

    const rows = db.query<{ userId: string }>`
      select userId
      from workChat.mentions
      where messageId = ${sent.id}
    `.all();

    equal(rows.map((row) => row.userId), [BEN.id]);
    equal(told.length, 1);
    equal(told[0].mentionedUserId, BEN.id);
    equal(told[0].byUserId, ADA.id);
    equal(told[0].subject, deal);
    equal(told[0].messageId, sent.id);
    equal(told[0].text, "@Ben Ortiz and again @Ben Ortiz, can you call them?");
  });

  test("a person who mentions themselves is not told", () => {
    const told: Mention[] = [];

    setUp({
      onMention: (mention) => {
        told.push(mention);
      },
    });

    send(subject(), `Note to ${mentionToken(ADA.id)}.`);

    equal(told.length, 0);
  });

  test("a message cannot mention a person who cannot see the subject", () => {
    setUp({ mentionable: () => [ADA, BEN] });

    const deal = subject();

    refuses(() => send(deal, `Ask ${mentionToken(CAM.id)}.`), ValidationError);
    refuses(() => send(deal, `Ask ${mentionToken(STRANGER)}.`), ValidationError);
  });

  test("an edit tells the hook only of the people it adds", () => {
    const told: Mention[] = [];

    setUp({
      onMention: (mention) => {
        told.push(mention);
      },
    });

    const deal = subject();
    const view = viewOf(deal);
    const sent = view.insert({ body: `Ask ${mentionToken(BEN.id)}.` });

    view.update({ ...sent, body: `Ask ${mentionToken(BEN.id)} and ${mentionToken(CAM.id)}.` });

    equal(told.map((mention) => mention.mentionedUserId), [BEN.id, CAM.id]);

    view.update({ ...sent, body: `Ask ${mentionToken(CAM.id)}.` });

    const rows = db.query<{ userId: string }>`
      select userId
      from workChat.mentions
      where messageId = ${sent.id}
    `.all();

    equal(rows.map((row) => row.userId), [CAM.id]);
    equal(told.length, 2);
  });

  test("the onMessage hook is given the stored message with names for its mentions", () => {
    const told: PostedMessage[] = [];

    setUp({
      onMessage: (message) => {
        told.push(message);
      },
    });

    const deal = subject();
    const sent = send(deal, `Thanks ${mentionToken(CAM.id)}!`);

    equal(told.length, 1);
    equal(told[0].messageId, sent.id);
    equal(told[0].userId, ADA.id);
    equal(told[0].subject, deal);
    equal(told[0].text, "Thanks @Cam Reyes!");
  });

  test("an onMessage hook that throws undoes the message", () => {
    setUp({
      onMessage: () => {
        throw new Error("the app refused");
      },
    });

    const deal = subject();

    refuses(() => send(deal, "Never stored."), Error);

    equal(db.query`select 1 from workChat.messages where subjectId = ${deal.id}`.empty(), true);
    equal(counts(deal, ADA), null);
  });

  test("an onMention hook that throws undoes the message and its mention", () => {
    setUp({
      onMention: () => {
        throw new Error("the app refused");
      },
    });

    const deal = subject();

    refuses(() => send(deal, `Ask ${mentionToken(BEN.id)}.`), Error);

    equal(db.query`select 1 from workChat.messages where subjectId = ${deal.id}`.empty(), true);
    equal(counts(deal, BEN), null);
  });

  test("recordMessage stores a message for any person, at a time given", () => {
    setUp();

    const deal = subject();
    const at = new Date("2026-11-30T15:04:05.000Z");
    const row = recordMessage({ subject: deal, userId: STRANGER, body: "From an import.", createdAt: at });

    equal(row.userId, STRANGER);
    equal(+stored(row.id).createdAt, +at);
  });

  test("deleteConversation removes a subject's messages, mentions and followers, and no other subject's", () => {
    setUp();

    const gone = subject();
    const kept = subject();

    send(gone, `Ask ${mentionToken(BEN.id)}.`);
    send(kept, "Stays.");
    deleteConversation(gone);

    equal(viewOf(gone).length, 0);
    equal(counts(gone, ADA), null);
    equal(counts(gone, BEN), null);
    equal(viewOf(kept).length, 1);
    assert(counts(kept, ADA) !== null, "the other subject keeps its follower");
  });
});
