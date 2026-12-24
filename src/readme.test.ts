import { AuthError, ForbiddenError, test, equal } from "@elements/app";
import { openChat } from "./chat";
import { WorkChatHooks, configure } from "./configure";
import { recordMessage } from "./messages";
import { ChatUser, Subject, WorkChatAction } from "./models";
import inboxLoad from "./pages/inbox";
import { chatUsers, markRead, sendTyping } from "./rpc";
import { watchUnread } from "./unread";
import { ADA, BEN, CAM, RESPONSE, refuses, request, subject, viewOf } from "./test-data";

/* Who is signed in, with the roles the app's users table gives them. */
let me: { id: string; roles: string[] } | undefined;

/* The functions of `@elements/auth` the README's hooks call, with the same
   signatures, over the user of this file. The package does not depend on
   `@elements/auth`, so the tests stand in for it. */
const auth = {
  currentUser: () => me,
  listUsers: () => [ADA, BEN, CAM].map((user) => ({ id: user.id, name: user.name, email: "" })),

  requireRoles: (roles: string[]) => {
    if (me === undefined) {
      throw new AuthError();
    }

    if (!roles.every((role) => me!.roles.includes(role))) {
      throw new ForbiddenError();
    }

    return me;
  },
};

function people(): ChatUser[] {
  return auth.listUsers().map((user) => ({ id: user.id, name: user.name || user.email }));
}

/* The app's own function of the README's Hooks example: the people who may
   see a record. */
let members: ChatUser[] = [];

function membersOf(of: Subject): ChatUser[] {
  return members;
}

/* The hooks of the README's Setup, as the README prints them, so the build
   type checks them and the tests run them. */
const SETUP: WorkChatHooks = {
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
};

/* The hooks of the README's Hooks section, as the README prints them. */
const BY_RECORD: WorkChatHooks = {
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
};

/* The calls a visitor and a user with no role are refused. */
function refusedCalls(deal: Subject): Record<string, () => unknown> {
  return {
    openChat: () => openChat(deal),
    "send a message": () => viewOf(deal).insert({ body: "Let me in." }),
    markRead: () => markRead(deal),
    sendTyping: () => sendTyping(deal),
    chatUsers: () => chatUsers(deal, [ADA.id]),
    watchUnread: () => watchUnread(),
    inbox: () => inboxLoad(request(), RESPONSE),
  };
}

/* Nobody is refused with an AuthError, a 401, and a signed-in user with no
   role with a ForbiddenError, a 403. */
function refusesNobodyAndNoRole(deal: Subject): void {
  me = undefined;

  for (const call of Object.values(refusedCalls(deal))) {
    refuses(call, AuthError);
  }

  me = { id: BEN.id, roles: [] };

  for (const call of Object.values(refusedCalls(deal))) {
    refuses(call, ForbiddenError);
  }
}

test("readme", () => {
  test("the setup's hook refuses a visitor and a user with no role, and gives staff the conversations", () => {
    const deal = subject();
    const adas = recordMessage({ subject: deal, userId: ADA.id, body: "Ada wrote this." });

    configure({}, SETUP);

    me = { id: BEN.id, roles: ["staff"] };
    equal(openChat(deal).messages.length, 1);

    const view = viewOf(deal);

    equal(view.insert({ body: "From Ben." }).userId, BEN.id);
    refuses(() => view.update({ ...adas, body: "", deletedAt: new Date() }), ForbiddenError);

    refusesNobodyAndNoRole(deal);
  });

  test("the hook by record refuses a visitor and a person who is not a member, and gives a member the conversation", () => {
    const deal = subject();

    recordMessage({ subject: deal, userId: ADA.id, body: "Ada wrote this." });
    members = [ADA, BEN];
    configure({}, BY_RECORD);

    me = { id: BEN.id, roles: ["staff"] };
    equal(openChat(deal).messages.length, 1);
    equal(viewOf(deal).insert({ body: "From Ben." }).userId, BEN.id);

    me = { id: CAM.id, roles: ["staff"] };
    refuses(() => openChat(deal), ForbiddenError);
    refuses(() => viewOf(deal).insert({ body: "Let me in." }), ForbiddenError);
    refuses(() => chatUsers(deal, [ADA.id]), ForbiddenError);

    refusesNobodyAndNoRole(deal);
  });
});
