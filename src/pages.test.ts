import { test, assert, equal } from "@elements/app";
import { openChat } from "./chat";
import { recordMessage } from "./messages";
import { mentionToken } from "./models";
import inboxLoad, { INBOX_PAGE_SIZE } from "./pages/inbox";
import { Inbox } from "./pages/inbox/template";
import { Chat } from "./templates/chat";
import { UnreadBadge } from "./templates/unread-badge";
import { follow, watchUnread } from "./unread";
import { ADA, BEN, CAM, RESPONSE, as, request, send, setUp, subject } from "./test-data";

/* The address an app's page passes to the inbox. It has a start no template writes. */
const LINKS = {
  subject: (kind: string, id: string) => `/y-${kind}/${id}`,
};

/* Every href of a page. */
function links(page: string): string[] {
  return [...page.matchAll(/href=['"]([^'"]*)['"]/g)].map((match) => match[1]);
}

/* A page without the comments the renderer leaves between pieces of text. */
function clean(page: string): string {
  return page.replace(/<!--.*?-->/g, "");
}

test("pages", () => {
  test("the inbox lists the current user's unread conversations with their newest message", () => {
    setUp({ subjects: (subjects) => subjects.map((each) => ({ ...each, title: `Deal ${each.id}` })) });

    const first = subject();
    const second = subject();

    as(CAM);
    follow(first, CAM.id);
    follow(second, CAM.id);
    recordMessage({ subject: first, userId: ADA.id, body: "Older." });
    recordMessage({ subject: second, userId: BEN.id, body: `Newer, ${mentionToken(CAM.id)}.` });

    const data = inboxLoad(request(), RESPONSE);
    const mine = data.rows.filter((row) => row.id === first.id || row.id === second.id);

    equal(data.title, "Inbox");
    equal(data.page, 1);

    equal(mine.map((row) => [row.title, row.lastBy, row.lastByMe, row.lastText, row.unread, row.unreadMentions]), [
      [`Deal ${second.id}`, "Ben Ortiz", false, "Newer, @Cam Reyes.", 1, 1],
      [`Deal ${first.id}`, "Ada Park", false, "Older.", 1, 0],
    ]);
  });

  test("the inbox shows fifty conversations to a page, and says whether more follow", () => {
    setUp();
    as(CAM);

    for (let index = 0; index <= INBOX_PAGE_SIZE; index += 1) {
      const deal = subject();

      follow(deal, CAM.id);
      recordMessage({ subject: deal, userId: ADA.id, body: `Deal ${index}.` });
    }

    const first = inboxLoad(request(), RESPONSE);

    equal(first.rows.length, INBOX_PAGE_SIZE);
    equal(first.hasNext, true);
    equal(inboxLoad(request({ page: "2" }), RESPONSE).page, 2);
    equal(inboxLoad(request({ page: "x" }), RESPONSE).page, 1);
  });

  test("every link of the inbox is the app's address of a record, or a page of the inbox", () => {
    setUp();
    as(CAM);

    const deal = subject();

    follow(deal, CAM.id);
    recordMessage({ subject: deal, userId: ADA.id, body: "See https://example.com/elsewhere for more." });

    const data = inboxLoad(request(), RESPONSE);
    const page = clean(new Inbox({ data: { ...data, page: 2, hasNext: true }, links: LINKS }).toHtml());
    const hrefs = links(page);

    assert(hrefs.includes(`/y-deal/${deal.id}`), "the row links to the record");
    assert(hrefs.includes("?page=1") && hrefs.includes("?page=3"), "the pages are relative query links");

    for (const href of hrefs) {
      assert(href.startsWith("/y-deal/") || href.startsWith("?page="), `${href} is not an address the app gave`);
    }
  });

  test("an empty inbox says so", () => {
    setUp();

    const page = clean(new Inbox({ data: { title: "Inbox", rows: [], page: 1, hasNext: false }, links: LINKS }).toHtml());

    assert(page.includes("Nothing unread"), "the empty state is drawn");
    equal(links(page), []);
  });

  test("the chat draws what a person typed as text, and a link only for an address", () => {
    setUp();

    const deal = subject();

    send(deal, `<script>alert(1)</script> <img src=x onerror=alert(2)> ${mentionToken(BEN.id)} https://example.com/a`);

    const page = clean(new Chat({ data: openChat(deal) }).toHtml());

    assert(!page.includes("<script>alert(1)"), "a script tag is not written as HTML");
    assert(!page.includes("<img src=x"), "an image tag is not written as HTML");
    assert(page.includes("&lt;script"), "the tag is drawn as the text it is");
    assert(page.includes("@Ben Ortiz"), "the mention is drawn as a name");
    equal(links(page), ["https://example.com/a"]);
    assert(/rel=['"]noopener noreferrer nofollow['"]/.test(page), "the link cannot reach the page that opened it");
  });

  test("the chat of a person who may not write has no composer, and a deleted message has no text", () => {
    setUp();

    const deal = subject();
    const sent = send(deal, "Secret that was deleted.");

    recordMessage({ subject: deal, userId: BEN.id, body: "Still here." });
    send(deal, "x");

    const view = openChat(deal).messages;

    view.update({ ...sent, body: "", deletedAt: new Date() });

    setUp({ authorize: (action) => action === 0 });

    const page = clean(new Chat({ data: openChat(deal) }).toHtml());

    assert(page.includes("Message deleted"), "the deleted line is drawn");
    assert(!page.includes("Secret that was deleted."), "the deleted text is gone");
    assert(page.includes("Still here."), "the other message is drawn");
    assert(!page.includes("<textarea"), "there is no composer");
    assert(page.includes("You cannot write in it."), "the page says why");
  });

  test("the badge draws the count of one subject, of every subject, and nothing for none", () => {
    setUp();

    const first = subject();
    const second = subject();
    const quiet = subject();

    as(CAM);

    for (const each of [first, second, quiet]) {
      follow(each, CAM.id);
    }

    recordMessage({ subject: first, userId: ADA.id, body: "One." });
    recordMessage({ subject: first, userId: ADA.id, body: "Two." });
    recordMessage({ subject: second, userId: ADA.id, body: `Three, ${mentionToken(CAM.id)}.` });

    const unread = watchUnread();
    const one = clean(new UnreadBadge({ unread, subject: first }).toHtml());
    const mentioned = clean(new UnreadBadge({ unread, subject: second }).toHtml());
    const none = clean(new UnreadBadge({ unread, subject: quiet }).toHtml());

    assert(one.includes(">2<") && one.includes("2 unread messages"), `the count of one subject: ${one}`);
    assert(mentioned.includes("@1") && mentioned.includes("1 mention of you"), `a mention is marked: ${mentioned}`);
    assert(!none.includes("badge "), `nothing unread draws no badge: ${none}`);
  });
});
