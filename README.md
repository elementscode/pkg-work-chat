# @elements/work-chat

A live conversation on any record of an app: a deal, an invoice, a task, a
support request. The app says what the record is with a subject,
`{ kind: "deal", id }`, and places the `<Chat>` template on the record's
page. A message one person sends appears at once for everyone who has that
record open. The package also gives each person their unread counts and an
inbox of the conversations they have not read.

The package imports no other catalog package. It sends no email and no push
notification, has no direct messages between people without a record, no
file attachments, and no video or voice.

## Integration

### Install

```bash Terminal
elements install @elements/work-chat
```

### Config Keys

The package reads no key.

### Setup

```ts setup/packages.ts
import * as workChat from "@elements/work-chat";

const PEOPLE = [
  { id: "3f2b8c1e-6a4d-4e9b-8c7a-5d1e2f3a4b6c", name: "First Person" },
  { id: "9a7c5e3b-1d2f-4a6b-8c0d-2e4f6a8b0c1d", name: "Second Person" },
];

workChat.configure({}, {
  authorize: () => true,
  currentUserId: () => PEOPLE[0].id,
  users: (ids) => PEOPLE.filter((person) => ids.includes(person.id)),
  mentionable: () => PEOPLE,
  subjects: (subjects) => subjects.map((subject) => ({ ...subject, title: `Deal ${subject.id.slice(0, 8)}` })),
});
```

These hooks make the chat work in an app with no users. Each id is a UUID.

### Routes

The chat is a template on the page of a record. The page's route opens the
conversation and the template draws it:

```ts app/pages/deal/index.ts
import { Request, Response } from "@elements/app";
import { openChat } from "@elements/work-chat";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ chat: openChat({ kind: "deal", id: req.params.id }) });
}
```

```ehtml app/pages/deal/template.ehtml
import "#app/shared/styles/page.css";
import type { ChatData } from "@elements/work-chat";
import { Chat } from "@elements/work-chat/templates/chat";

<html lang="en" (chat: ChatData)>
  <head>
    <title>Deal</title>
  </head>
  <body>
    <Chat data={chat} />
  </body>
</html>
```

`<Chat>` is 36rem high. `height` takes any CSS length: `height="100%"` fills
a side panel that has a height. It fits a panel 360px wide.

The inbox is a page, with the same two files:

```ts app/pages/inbox/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/work-chat/pages/inbox";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/inbox/template.ehtml
import "#app/shared/styles/page.css";
import type { InboxData } from "@elements/work-chat/pages/inbox";
import { Inbox } from "@elements/work-chat/pages/inbox/template";

<html lang="en" (data: InboxData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Inbox {data} links={{ subject: (kind, id) => `/${kind}s/${id}` }} />
  </body>
</html>
```

| Folder | Route | Required `links` |
|---|---|---|
| `inbox` | `/inbox` | `subject: (kind: string, id: string) => string`, the page of a record |

```ts index.ts
import { clearViewers } from "@elements/work-chat";
import deal from "#app/pages/deal";
import inbox from "#app/pages/inbox";

app.route("/deals/:id", deal);
app.route("/inbox", inbox);

app.start(config);

// Removes the "viewing now" rows this machine left when it last stopped.
clearViewers();
```

A badge with a live count goes on any page: a card of a board, a row, a menu
entry. The route passes `unread: watchUnread()` from `@elements/work-chat`,
and the template draws one badge per record from that one value:

```ehtml Badge
import type { LiveView } from "@elements/app";
import type { Follower } from "@elements/work-chat/models";
import { UnreadBadge } from "@elements/work-chat/templates/unread-badge";

<UnreadBadge unread={unread} subject={{ kind: "deal", id: deal.id }} />
<UnreadBadge unread={unread} />
```

`unread` is a `LiveView<Follower>`. With no `subject` the badge counts every
record, for a menu entry.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/inbox` | Inbox | `inbox` |

### Hooks

With `@elements/auth`, and a deal the app owns:

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as workChat from "@elements/work-chat";
import { canSeeDeal, dealTitles, peopleOnDeal } from "#app/shared/deals";

workChat.configure({}, {
  authorize: (action, subject) => {
    const user = auth.currentUser();

    if (user === undefined) {
      return false;
    }

    return subject === null || canSeeDeal(user.id, subject.id);
  },
  currentUserId: () => auth.currentUser()?.id ?? null,
  users: (ids) => auth.listUsers().filter((user) => ids.includes(user.id)),
  mentionable: (subject) => peopleOnDeal(subject.id),
  subjects: (subjects) => dealTitles(subjects.map((subject) => subject.id)),
  onMention: (mention) => {
    new MentionEmailJob(mention).schedule();
  },
});
```

`authorize` is asked with the subject each time a conversation is opened and
each time a message is sent, changed or deleted. A person the hook refuses
is given no message of that subject, when the page opens or afterwards.
Hooks lists every hook.

## Exports

Each function is exported from `@elements/work-chat`. A subject is
`{ kind, id }`: `kind` is lower case letters, digits and dashes, and `id` is
a UUID. An id of a person is a UUID.

| Function | What it does |
|---|---|
| `openChat(subject): ChatData` | Asks `authorize` for `Read` on the subject, then returns what `<Chat>` draws: the newest 50 messages as live rows, a listener for who is viewing and typing, and the people it names. |
| `watchUnread(): LiveView<Follower>` | Asks `authorize` for `Read` with a null subject, then returns the current user's rows that have something unread, live, for `<UnreadBadge>`. |
| `unreadCounts(userId, subjects): UnreadCount[]` | `{ kind, id, unread, unreadMentions }` for each subject, in one query. No hook is called. |
| `unreadTotal(userId): { unread, unreadMentions }` | The same over every subject the person follows. |
| `recordMessage({ subject, userId, body, createdAt? }): ChatMessage` | Stores a message as a person with no access check, for the app's own code, a job or a seed. Open pages of the subject receive it. |
| `follow(subject, userId)`, `unfollow(subject, userId)` | Starts and ends a person's unread count on a subject. A person also follows a subject by writing in it or by being mentioned. |
| `deleteConversation(subject)` | Deletes the subject's messages, mentions, followers and viewers. The app calls it when it deletes the record. |
| `clearViewers()` | Deletes the "viewing now" rows of this app machine. The app calls it once after `app.start(config)`. |

`@elements/work-chat/models` exports the types and the functions that also
run in the browser: `bodyParts`, `plainText`, `mentionToken`, `mentionedIds`,
`unreadOf`, `chatLines`, `dayLabel` and `timeLabel` among them, and the
constants `MESSAGE_LIMIT` (4000 characters) and `MESSAGES_A_MINUTE` (30).

`@elements/work-chat/templates/chat` exports `<Chat data height? class? />`,
and `templates/unread-badge` exports `<UnreadBadge unread subject? class? />`.

## Chat

- Messages are grouped by day. Messages one person writes within five
  minutes are drawn under one name.
- Enter sends and Shift+Enter starts a new line. The text stays in the
  composer when a send is refused, with the reason under it.
- The sender's message is drawn before the server answers, and removed if
  the server refuses it.
- A message is plain text with its line breaks. An address that starts with
  `http://` or `https://` is a link that opens in a new tab. No HTML and no
  formatting marks are read.
- Typing `@` offers the people the `mentionable` hook returns. A mention is
  stored as `<@` and the person's id and `>` in the body and as a row of
  `mentions`, so a person who changes their name is still mentioned.
- A person edits and deletes their own messages. A deleted message leaves
  the line "Message deleted".
- A reader who scrolled up keeps their place. A control at the bottom reads
  "2 new messages" and goes to the newest.
- "Show earlier messages" reads the 50 before the oldest shown.
- The head lists who has the conversation open now. A person leaves the
  list when their tab closes, when it has been hidden for a minute, or
  about two minutes after their connection is lost.
- "Ada is typing" shows while another person types.
- Opening a conversation, or having its newest message in view, marks it
  read.

A person may send 30 messages a minute, and a message holds 4000 characters.

## Hooks

The package awaits each hook.

| Hook | Type | What the app supplies |
|---|---|---|
| `authorize` | `(action: WorkChatAction, subject: Subject \| null) => boolean \| Promise<boolean>` | `true` to allow the action on the subject. Any other answer, and no hook, is a `ForbiddenError`. An error the hook throws is thrown on unchanged. The subject is null for the inbox and for `watchUnread`. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in person's id. Null is refused. |
| `users` | `(ids: string[]) => ChatUser[] \| Promise<ChatUser[]>` | `{ id, name, photo? }` for each id. `photo` is the address of a picture. A person left out is shown as "Someone". |
| `mentionable` | `(subject: Subject) => ChatUser[] \| Promise<ChatUser[]>` | The people who can see the subject. A message can mention only them. |
| `subjects` | `(subjects: Subject[]) => SubjectTitle[] \| Promise<SubjectTitle[]>` | `{ kind, id, title }` for each subject the current user may see. The inbox lists only those. |
| `onMessage` | `(message: PostedMessage) => void \| Promise<void>` | Called in the transaction that stores a message, with `{ subject, messageId, userId, text, createdAt }`. A throw undoes the message. |
| `onMention` | `(mention: Mention) => void \| Promise<void>` | Called in the same transaction once for each person a message names, with `{ subject, messageId, mentionedUserId, byUserId, text }`. The app sends its own notification. |

In `text` each mention is `@` and the person's name.

## Pages

`inbox` lists the conversations the current user follows that have an unread
message or an unread mention, the one written in last first, 50 to a page.
It reads the query `page`.

## Permissions

| `WorkChatAction` | What it guards |
|---|---|
| `Read` | `openChat`, marking a subject read, the `load` of the inbox and `watchUnread`. |
| `Post` | Sending a message, changing or deleting one's own, and reporting typing. |
| `Moderate` | Deleting another person's message. The person also needs `Post`. |

Access is checked when a page opens a conversation. A page that is already
open keeps receiving messages until it is closed or the person's session
ends, as `elements man livetable` describes for a view.

## Realtime

Messages are a LiveTable partitioned on the subject, so Elements sends a
page only the rows of the record it opened. Who is viewing and who is
typing travel on a Channel filtered by subject. The unread counts are a
LiveTable partitioned on the person. Each of the three is delivered through
the app's Postgres database to every app machine, so two people on two
machines see each other's messages, presence and counts. The rate limit and
the "viewing now" rows are rows of the same database.

## Tables

Schema `workChat`. Every table has `createdAt` and `updatedAt`. The id of a
record or a person has no foreign key.

| Table | Columns |
|---|---|
| `messages` | `subjectKind`, `subjectId`, `userId`, `body` (1 to 4000 characters, empty once deleted), `editedAt`, `deletedAt`. |
| `mentions` | `messageId`, `userId`, unique together. Deleted with its message. |
| `followers` | `userId`, `subjectKind`, `subjectId` (unique together), `lastReadAt`, `unread`, `unreadMentions`. Triggers on `messages` and `mentions` keep the two counts in the transaction that writes a message. |
| `viewers` | `listenerId` (the key), `subjectKind`, `subjectId`, `userId`, `host`: one row for each open page of a conversation. |

The package has no Postgres enum.

## Tests

`elements test` runs the package's tests.
