import { test, equal } from "@elements/app";
import {
  ChatMessage,
  Follower,
  bodyParts,
  chatLines,
  countLabel,
  dayLabel,
  draftToBody,
  isSubject,
  mentionToken,
  mentionedIds,
  newMessagesLabel,
  pageNumber,
  picksOf,
  plainText,
  typingLabel,
  unreadOf,
  whenLabel,
} from "./models";
import { ADA, BEN, CAM, PEOPLE, STRANGER } from "./test-data";

const DEAL = "11111111-1111-4111-8111-111111111111";

let made = 0;

/* A message of the deal at a local time such as "2026-12-21T09:00". */
function message(userId: string, at: string, body: string = "Text.", deleted: boolean = false): ChatMessage {
  made += 1;

  return {
    id: `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
    createdAt: new Date(at),
    subjectKind: "deal",
    subjectId: DEAL,
    userId,
    body: deleted ? "" : body,
    editedAt: null,
    deletedAt: deleted ? new Date(at) : null,
  };
}

function follower(subjectId: string, unread: number, unreadMentions: number): Follower {
  return {
    id: subjectId,
    userId: ADA.id,
    subjectKind: "deal",
    subjectId,
    lastReadAt: new Date(0),
    unread,
    unreadMentions,
  };
}

test("models", () => {
  test("a subject is a kind of lower case letters, digits and dashes, and a UUID", () => {
    equal(isSubject({ kind: "deal", id: DEAL }), true);
    equal(isSubject({ kind: "support-request2", id: DEAL }), true);
    equal(isSubject({ kind: "deal", id: ADA.id }), true);
    equal(isSubject({ kind: "deal", id: ADA.id.toUpperCase() }), false);
    equal(isSubject({ kind: "deal", id: ` ${DEAL} ` }), false);
    equal(isSubject({ kind: "deal", id: [DEAL] }), false);
    equal(isSubject({ kind: "Deal", id: DEAL }), false);
    equal(isSubject({ kind: "2deal", id: DEAL }), false);
    equal(isSubject({ kind: "deal", id: "42" }), false);
    equal(isSubject({ kind: "x".repeat(41), id: DEAL }), false);
    equal(isSubject(null), false);
    equal(isSubject("deal"), false);
  });

  test("the people a body mentions are read once each, in lower case, in order", () => {
    const body = `${mentionToken(BEN.id)} and ${mentionToken(ADA.id.toUpperCase())} and ${mentionToken(BEN.id)}`;

    equal(mentionedIds(body), [BEN.id, ADA.id]);
    equal(mentionedIds("No one, not even <@ben> or <@1234>."), []);
  });

  test("a body is drawn as text, links and mentions", () => {
    const parts = bodyParts(`Ask ${mentionToken(BEN.id)}: see https://example.com/a?b=1&c=2.`, PEOPLE);

    equal(parts.map((part) => [part.kind, part.text]), [
      ["text", "Ask "],
      ["mention", "@Ben Ortiz"],
      ["text", ": see "],
      ["link", "https://example.com/a?b=1&c=2"],
      ["text", "."],
    ]);

    equal(parts[1].userId, BEN.id);
    equal(parts[3].href, "https://example.com/a?b=1&c=2");
  });

  test("only an http or https address is a link, and HTML stays text", () => {
    const body = "<b>bold</b> javascript:alert(1) ftp://files.example.com www.example.com <a href=\"https://x.example\">x</a>";
    const parts = bodyParts(body, PEOPLE);

    equal(parts.filter((part) => part.kind === "link").map((part) => part.href), ["https://x.example"]);
    equal(parts.map((part) => part.text).join(""), body);
    equal(bodyParts("(see http://example.com/page)", PEOPLE)[1].href, "http://example.com/page");
  });

  test("a mention of a person nobody knows is drawn as Someone", () => {
    equal(plainText(`Ask ${mentionToken(STRANGER)}.`, PEOPLE), "Ask @Someone.");
    equal(plainText("", PEOPLE), "");
  });

  test("a draft's picked names become mentions, the longer name first", () => {
    const picked = [
      { id: ADA.id, name: "Ada" },
      { id: BEN.id, name: "Ada Park-Ortiz" },
    ];

    equal(draftToBody("  @Ada Park-Ortiz and @Ada and @Cam  ", picked), `${mentionToken(BEN.id)} and ${mentionToken(ADA.id)} and @Cam`);
  });

  test("a body goes back to the draft it came from", () => {
    const body = `Ask ${mentionToken(BEN.id)} and ${mentionToken(CAM.id)}.`;

    equal(plainText(body, PEOPLE), "Ask @Ben Ortiz and @Cam Reyes.");
    equal(draftToBody(plainText(body, PEOPLE), picksOf(body, PEOPLE)), body);
  });

  test("messages of one person within five minutes on one day are joined", () => {
    const lines = chatLines(
      [
        message(ADA.id, "2026-12-21T09:00"),
        message(ADA.id, "2026-12-21T09:04"),
        message(ADA.id, "2026-12-21T09:10"),
        message(BEN.id, "2026-12-21T09:11"),
        message(BEN.id, "2026-12-21T23:59"),
        message(BEN.id, "2026-12-22T00:01"),
      ],
      CAM.id,
      null,
      new Date("2026-12-22T12:00"),
    );

    equal(lines.map((line) => line.startsRun), [true, false, true, true, true, true]);
    equal(lines.map((line) => line.day), ["Yesterday", "", "", "", "", "Today"]);
    equal(lines.map((line) => line.startsNew), [false, false, false, false, false, false]);
  });

  test("the lines are in the order the messages were written, whatever order they are given in", () => {
    const first = message(ADA.id, "2026-12-21T09:00", "First.");
    const second = message(BEN.id, "2026-12-21T09:01", "Second.");
    const third = message(ADA.id, "2026-12-21T09:02", "Third.");

    equal(chatLines([third, first, second], CAM.id, null).map((line) => line.message.body), ["First.", "Second.", "Third."]);
  });

  test("the first message another person wrote after the reader last read is marked new, once", () => {
    const lines = chatLines(
      [
        message(BEN.id, "2026-12-21T09:00"),
        message(ADA.id, "2026-12-21T09:30"),
        message(BEN.id, "2026-12-21T09:31", "", true),
        message(BEN.id, "2026-12-21T09:32"),
        message(BEN.id, "2026-12-21T09:33"),
      ],
      ADA.id,
      new Date("2026-12-21T09:15"),
    );

    equal(lines.map((line) => line.startsNew), [false, false, false, true, false]);
    equal(lines[3].startsRun, true);
  });

  test("a day is Today, Yesterday, or a date, with the year when it is another year", () => {
    const now = new Date("2026-12-22T12:00");

    equal(dayLabel(new Date("2026-12-22T00:01"), now), "Today");
    equal(dayLabel(new Date("2026-12-21T23:59"), now), "Yesterday");
    equal(dayLabel(new Date("2026-12-01T10:00"), now), "Tue, Dec 1");
    equal(dayLabel(new Date("2025-12-31T10:00"), now), "Wed, Dec 31, 2025");
    equal(whenLabel(new Date("2026-12-22T15:42"), now), "3:42 PM");
    equal(whenLabel(new Date("2026-12-21T15:42"), now), "Yesterday");
  });

  test("unread rows are summed for one subject, or for every subject", () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const rows = [follower(DEAL, 2, 1), follower(other, 5, 0)];

    equal(unreadOf(rows, { kind: "deal", id: DEAL }), { kind: "deal", id: DEAL, unread: 2, unreadMentions: 1 });
    equal(unreadOf(rows, { kind: "invoice", id: DEAL }).unread, 0);
    equal(unreadOf(rows).unread, 7);
    equal(unreadOf([]).unread, 0);
  });

  test("the labels of counts and of people typing", () => {
    equal(countLabel(7), "7");
    equal(countLabel(100), "99+");
    equal(newMessagesLabel(1), "1 new message");
    equal(newMessagesLabel(2), "2 new messages");
    equal(typingLabel([]), "");
    equal(typingLabel(["Ada Park"]), "Ada Park is typing");
    equal(typingLabel(["Ada Park", "Ben Ortiz"]), "Ada Park and Ben Ortiz are typing");
    equal(typingLabel(["Ada Park", "Ben Ortiz", "Cam Reyes"]), "Several people are typing");
  });

  test("a page number is a whole number from 1, and anything else is 1", () => {
    equal(pageNumber("3"), 3);
    equal(pageNumber("0"), 1);
    equal(pageNumber("2.5"), 1);
    equal(pageNumber(undefined), 1);
  });
});
