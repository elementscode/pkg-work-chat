import { test, assert, equal, throws, db } from "@elements/app";
import { recordMessage } from "./messages";
import { mentionToken } from "./models";
import { ADA, BEN, setUp, subject } from "./test-data";

/* Checks that the database refuses a write, and names the rule it broke.
   Postgres holds a name such as messagesBody as messages_body. */
function refused(write: () => unknown, named: string): void {
  const err = throws(write);
  const said = String(err.message).toLowerCase().replace(/_/g, "");

  assert(said.includes(named.toLowerCase().replace(/_/g, "")), `expected ${named}, got ${err}`);
}

test("schema", () => {
  test("a message with no text is refused", () => {
    const deal = subject();

    refused(() => db.query`
      insert into workChat.messages (
        subjectKind,
        subjectId,
        userId,
        body
      ) values (
        ${deal.kind},
        ${deal.id},
        ${ADA.id},
        '   '
      )
    `, "messagesBody");
  });

  test("a message of more than 4000 characters is refused", () => {
    const deal = subject();

    refused(() => db.query`
      insert into workChat.messages (
        subjectKind,
        subjectId,
        userId,
        body
      ) values (
        ${deal.kind},
        ${deal.id},
        ${ADA.id},
        ${"x".repeat(4001)}
      )
    `, "messagesBody");
  });

  test("a deleted message cannot keep its text, and a message that is not deleted cannot lose it", () => {
    setUp();

    const sent = recordMessage({ subject: subject(), userId: ADA.id, body: "Kept." });

    refused(() => db.query`
      update workChat.messages
      set deletedAt = now()
      where id = ${sent.id}
    `, "messagesBody");

    refused(() => db.query`
      update workChat.messages
      set body = ''
      where id = ${sent.id}
    `, "messagesBody");
  });

  test("a subject kind with a capital, a space or more than 40 characters is refused", () => {
    for (const kind of ["Deal", "sales deal", "x".repeat(41), ""]) {
      refused(() => db.query`
        insert into workChat.messages (
          subjectKind,
          subjectId,
          userId,
          body
        ) values (
          ${kind},
          ${ADA.id},
          ${ADA.id},
          'x'
        )
      `, "messagesSubjectKind");

      refused(() => db.query`
        insert into workChat.followers (
          userId,
          subjectKind,
          subjectId
        ) values (
          ${ADA.id},
          ${kind},
          ${ADA.id}
        )
      `, "followersSubjectKind");

      refused(() => db.query`
        insert into workChat.viewers (
          listenerId,
          subjectKind,
          subjectId,
          userId,
          host
        ) values (
          ${`page-${kind.length}`},
          ${kind},
          ${ADA.id},
          ${ADA.id},
          'machine'
        )
      `, "viewersSubjectKind");
    }
  });

  test("a message cannot be edited before it was written", () => {
    setUp();

    const sent = recordMessage({ subject: subject(), userId: ADA.id, body: "Now." });

    refused(() => db.query`
      update workChat.messages
      set editedAt = createdAt - interval '1 second'
      where id = ${sent.id}
    `, "messagesEdited");
  });

  test("a message names a person once", () => {
    setUp();

    const sent = recordMessage({ subject: subject(), userId: ADA.id, body: `Ask ${mentionToken(BEN.id)}.` });

    refused(() => db.query`
      insert into workChat.mentions (
        messageId,
        userId
      ) values (
        ${sent.id},
        ${BEN.id}
      )
    `, "mentionsMessageIdUserId");
  });

  test("a mention needs its message, and is deleted with it", () => {
    setUp();

    refused(() => db.query`
      insert into workChat.mentions (
        messageId,
        userId
      ) values (
        ${ADA.id},
        ${BEN.id}
      )
    `, "foreign key");

    const sent = recordMessage({ subject: subject(), userId: ADA.id, body: `Ask ${mentionToken(BEN.id)}.` });

    db.query`
      delete from workChat.messages
      where id = ${sent.id}
    `;

    equal(db.query`select 1 from workChat.mentions where messageId = ${sent.id}`.empty(), true);
  });

  test("a person follows a subject once", () => {
    const deal = subject();

    db.query`
      insert into workChat.followers (
        userId,
        subjectKind,
        subjectId
      ) values (
        ${ADA.id},
        ${deal.kind},
        ${deal.id}
      )
    `;

    refused(() => db.query`
      insert into workChat.followers (
        userId,
        subjectKind,
        subjectId
      ) values (
        ${ADA.id},
        ${deal.kind},
        ${deal.id}
      )
    `, "followersUserSubject");
  });

  test("an unread count is never below zero", () => {
    const deal = subject();

    refused(() => db.query`
      insert into workChat.followers (
        userId,
        subjectKind,
        subjectId,
        unread
      ) values (
        ${ADA.id},
        ${deal.kind},
        ${deal.id},
        -1
      )
    `, "followersUnread");

    refused(() => db.query`
      insert into workChat.followers (
        userId,
        subjectKind,
        subjectId,
        unreadMentions
      ) values (
        ${ADA.id},
        ${deal.kind},
        ${deal.id},
        -1
      )
    `, "followersUnreadMentions");
  });

  test("a viewer row needs the machine that holds its page, and a page has one row", () => {
    const deal = subject();

    refused(() => db.query`
      insert into workChat.viewers (
        listenerId,
        subjectKind,
        subjectId,
        userId,
        host
      ) values (
        'page-a',
        ${deal.kind},
        ${deal.id},
        ${ADA.id},
        ''
      )
    `, "viewersHostGiven");

    db.query`
      insert into workChat.viewers (
        listenerId,
        subjectKind,
        subjectId,
        userId,
        host
      ) values (
        'page-b',
        ${deal.kind},
        ${deal.id},
        ${ADA.id},
        'machine'
      )
    `;

    refused(() => db.query`
      insert into workChat.viewers (
        listenerId,
        subjectKind,
        subjectId,
        userId,
        host
      ) values (
        'page-b',
        ${deal.kind},
        ${deal.id},
        ${BEN.id},
        'machine'
      )
    `, "viewers_pkey");
  });

  test("a changed row gets a new updatedAt", () => {
    setUp();

    const sent = recordMessage({ subject: subject(), userId: ADA.id, body: "First." });

    const before = db.query<{ updatedAt: Date }>`
      select updatedAt
      from workChat.messages
      where id = ${sent.id}
    `.firstOrThrow().updatedAt;

    const after = db.query<{ updatedAt: Date }>`
      update workChat.messages
      set
        body = 'Second.',
        updatedAt = ${new Date(0)}
      where id = ${sent.id}
      returning updatedAt
    `.firstOrThrow().updatedAt;

    assert(+after >= +before, "the trigger set updatedAt, not the statement");
  });
});
