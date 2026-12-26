![A deal page: the deal's stage, amount and details, and on the right the sales team's conversation about the deal, with mentions.](.github/work-chat.png)

# @elements/work-chat

A live conversation on any record of an app: a deal, an invoice, a task, a
support request. The app says what the record is with a subject,
`{ kind: "deal", id }`, and places the `<Chat>` template on the record's
page. A message one person sends appears at once for everyone who has that
record open. The package also gives each person their unread counts and an
inbox of the conversations they have not read.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/work-chat
```

Or tell your agent to add `@elements/work-chat` to your app.

Every conversation is about a record, and a message is text with mentions.
The app's `onMention` hook tells a mentioned person, for example with an
email sent through `@elements/email`.

## Integration

### Install

```bash Terminal
elements install @elements/work-chat
```

### Config Keys

The package reads no key.

### Setup

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as workChat from "@elements/work-chat";
import { WorkChatAction } from "@elements/work-chat/models";
import type { ChatUser } from "@elements/work-chat/models";

function people(): ChatUser[] {
  return auth.listUsers().map((user) => ({ id: user.id, name: user.name || user.email }));
}

workChat.configure({}, {
  authorize: (action) => {
    switch (action) {
      case WorkChatAction.Read:
      case WorkChatAction.Post:
        auth.requireRoles(["staff"]);

        return true;

      case WorkChatAction.Moderate:
        auth.requireRoles(["owner"]);

        return true;

      default:
        return false;
    }
  },
  currentUserId: () => auth.currentUser()?.id ?? null,
  users: (ids) => people().filter((person) => ids.includes(person.id)),
  mentionable: () => people(),
  subjects: (subjects) => subjects.map((subject) => ({ ...subject, title: `Deal ${subject.id.slice(0, 8)}` })),
});
```

The five hooks read the people and their roles from `@elements/auth`. Every
function is for a signed-in user: with nobody signed in the package throws
an `AuthError` before it asks `authorize`. Each id is a UUID.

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
import "./style.css";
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

```css app/pages/deal/style.css
@import "#app/shared/styles/page.css";
```

`<Chat>` is 36rem high. `height` takes any CSS length: `height="100%"` fills
a side panel that has a height. It fits a panel 360px wide.

The inbox is a page, with the same three files:

```ts app/pages/inbox/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/work-chat/pages/inbox";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/inbox/template.ehtml
import "./style.css";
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
import deal from "#app/pages/deal";
import inbox from "#app/pages/inbox";

app.route("/deals/:id", deal);
app.route("/inbox", inbox);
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

With `@elements/auth`, a person with the `staff` role reads and writes the
conversations of the records they are a member of:

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as workChat from "@elements/work-chat";
import { WorkChatAction } from "@elements/work-chat/models";
import type { Mention, Subject } from "@elements/work-chat/models";

workChat.configure({}, {
  authorize: (action: WorkChatAction, subject: Subject | null) => {
    const user = auth.requireRoles(["staff"]);

    switch (action) {
      case WorkChatAction.Read:
      case WorkChatAction.Post:
        return subject === null || membersOf(subject).some((member) => member.id === user.id);

      case WorkChatAction.Moderate:
        return user.roles.includes("manager");

      default:
        return false;
    }
  },
  currentUserId: () => auth.currentUser()?.id ?? null,
  users: (ids) => people().filter((person) => ids.includes(person.id)),
  mentionable: (subject) => membersOf(subject),
  subjects: (subjects) => subjects.map((subject) => ({ ...subject, title: `${subject.kind} ${subject.id}` })),
  onMention: (mention: Mention) => {
    console.log(`${mention.byUserId} mentioned ${mention.mentionedUserId}: ${mention.text}`);
  },
});
```

An app with records decides by the record. `people` is the function of
Setup, and `membersOf` is the app's own: the people who may see a record, as
`ChatUser[]`. `authorize` returns whether the signed-in user is one of them,
`mentionable` returns them, `subjects` returns each record's name, and
`onMention` schedules the app's own email job. `authorize` is asked with the
subject each time a conversation is opened and each time a message is sent,
changed or deleted. A person the hook refuses is sent no message of that
subject. A person the app takes off a record stops following it when the
next message is stored, and `watchUnread` asks `Read` for each subject it
counts, so that person is sent no more of the record's unread counts. Hooks
lists every hook.

## Exports

Each function is exported from `@elements/work-chat`. A subject is
`{ kind, id }`: `kind` is lower case letters, digits and dashes, and `id` is
a UUID. An id of a person is a UUID.

| Function | What it does | Access |
|---|---|---|
| `openChat(subject): ChatData` | Asks `authorize` for `Read` on the subject, then returns what `<Chat>` draws: the newest 50 messages as live rows, a listener for who is viewing and typing, and the people it names. | checks access itself |
| `watchUnread(): LiveView<Follower>` | Asks `authorize` for `Read` with a null subject, then returns the current user's follower rows that have an unread message or an unread mention, as live rows for `<UnreadBadge>`. | checks access itself |
| `unreadCounts(userId, subjects): UnreadCount[]` | `{ kind, id, unread, unreadMentions }` for each subject, in one query. | the caller authorizes |
| `unreadTotal(userId): { unread, unreadMentions }` | The same over every subject the person follows. | the caller authorizes |
| `recordMessage({ subject, userId, body, createdAt? }): ChatMessage` | Stores a message as a person, for the app's own code, a job or a seed. Open pages of the subject receive it. | the caller authorizes |
| `follow(subject, userId)`, `unfollow(subject, userId)` | Starts and ends a person's unread count on a subject. A person also follows a subject by writing in it or by being mentioned. | the caller authorizes |
| `deleteConversation(subject)` | Deletes the subject's messages, mentions, followers and viewers. The app calls it when it deletes the record. | the caller authorizes |
| `clearViewers()` | Deletes the "viewing now" rows this app machine wrote, for a script or a test. | the caller authorizes |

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
  list three seconds after their tab closes, about a minute after they go
  to another page, and about two minutes after their connection is lost or
  their app machine stops.
- "Ada is typing" shows while another person types.
- Opening a conversation, or having its newest message in view, marks it
  read.

A person may send 30 messages a minute, and a message holds 4000 characters.

## Hooks

The package awaits each hook.

| Hook | Type | What the app supplies |
|---|---|---|
| `authorize` | `(action: WorkChatAction, subject: Subject \| null) => boolean \| Promise<boolean>` | `true` to allow the action on the subject. Any other answer, and no hook, is a `ForbiddenError`. An error the hook throws is thrown on unchanged. It is asked only about a signed-in user. The subject is null for the inbox and for `watchUnread`, which then asks once for each subject it counts. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in person's id. Null is nobody, and every function then throws an `AuthError`. |
| `users` | `(ids: string[]) => ChatUser[] \| Promise<ChatUser[]>` | `{ id, name, photo? }` for each id. `photo` is the address of a picture. A person left out is shown as "Someone". |
| `mentionable` | `(subject: Subject) => ChatUser[] \| Promise<ChatUser[]>` | The people who can see the subject. A message can mention only them, and when a message is stored a follower who is not among them stops following the subject. |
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

`authorize` is asked when a page opens a conversation and again for every
message sent, changed or deleted, every read mark and every typing report. A
page receives a conversation's messages from the moment `openChat` returns
until the page is closed or the person's session ends, which is when Elements
stops a view (`elements man livetable`). A person's unread count of a subject
ends when the first message is stored after the `mentionable` hook stops
returning them, and when their next `watchUnread` is refused `Read` on it.

## Realtime

Messages are a LiveTable partitioned on the subject, so Elements sends a
page only the rows of the record it opened. Who is viewing and who is
typing travel on a Channel filtered by subject. The unread counts are a
LiveTable partitioned on the person. Each of the three is delivered through
the app's Postgres database to every app machine, so two people on two
machines see each other's messages, presence and counts. The rate limit and
the "viewing now" rows are rows of the same database.

Writes on one subject take turns: a message, a new follower and a read each
take a Postgres advisory lock named for the subject until their transaction
ends. So an unread count is exactly the number of messages written after
the person last read, whatever arrives at the same moment.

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
