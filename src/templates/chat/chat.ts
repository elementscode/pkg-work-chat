/* What the chat template does in the browser beyond drawing: sending,
   editing and deleting through the live rows, the mention list, who is
   viewing and typing, marking the conversation read, and keeping the
   reader's place. Only the template's event handlers call these. */

import type { Listener } from "@elements/app";
import type { ChatData } from "../../chat";
import {
  ChatMessage,
  ChatSignal,
  ChatUser,
  MESSAGE_LIMIT,
  PickedMention,
  draftToBody,
  mentionedIds,
  picksOf,
  plainText,
  timeLabel,
  userName,
} from "../../models";
import { chatUsers, keepViewing, markRead, sendTyping } from "../../rpc";

/* How often an open chat writes its "viewing now" row again. The server
   stops counting a row 90 seconds after its last write. */
const VIEWING_EVERY = 30000;

/* How often a person who is typing is reported, and how long they are
   shown as typing after the last report. */
const TYPING_EVERY = 2000;

const TYPING_SHOWN = 4000;

/* How long after a message comes into view the conversation is marked read. */
const READ_AFTER = 400;

/* The most people the mention list offers at once. */
const OFFERED = 6;

/** What the template keeps for itself while the page is open. */
export interface ChatUi {
  /** The text in the composer, with each mention as @ and a name. */
  draft: string;

  /** The people picked from the mention list for this draft. */
  picked: PickedMention[];
  sending: boolean;

  /** What the last refused send, edit or delete said. Empty is nothing. */
  error: string;

  /** Whether the newest message is in view. The list sets it. */
  atBottom: boolean;

  /** The time of the newest message the reader has had in view. */
  seenAt: number;

  /** The id of the message being edited. Empty is none. */
  editingId: string;
  editDraft: string;
  editPicked: PickedMention[];
  saving: boolean;

  /** The message the delete dialog asks about. */
  deleting: ChatMessage | null;
  deleteOpen: boolean;

  /** The ids of the people viewing now. */
  present: string[];

  /** The ids of the people typing now. */
  typers: string[];

  /** The people the chat can name. It grows when a message names someone new. */
  people: ChatUser[];

  /** The mention list: whether it is shown, where its @ is in the draft, and what was typed after it. */
  menuOpen: boolean;
  menuStart: number;
  menuQuery: string;
  menuIndex: number;
  loadingOlder: boolean;
}

/* What is running for one chat on the page and is never drawn. */
interface Running {
  typedAt: number;
  typerTimers: Map<string, number>;
  readTimer: number;
  viewingTimer: number;
  readDue: boolean;
  asked: Set<string>;
  onVisibility: () => unknown;

  /** The time of the newest message when the page opened. */
  openedAt: number;
}

const running = new Map<string, Running>();

function keyOf(data: ChatData): string {
  return `${data.subject.kind}-${data.subject.id}`;
}

/** The id of the chat's composer, which no other chat on the page has. */
export function composerId(data: ChatData): string {
  return `work-chat-composer-${keyOf(data)}`;
}

/** The id of the chat's mention list. */
export function menuId(data: ChatData): string {
  return `work-chat-menu-${keyOf(data)}`;
}

/** The id of one row of the mention list. */
export function optionId(data: ChatData, userId: string): string {
  return `${menuId(data)}-${userId}`;
}

function newest(messages: Iterable<ChatMessage>): number {
  let at = 0;

  for (const message of messages) {
    at = Math.max(at, +message.createdAt);
  }

  return at;
}

/** The template's state as the page opens. The current user is listed as viewing from the start. */
export function createUi(data: ChatData): ChatUi {
  return {
    draft: "",
    picked: [],
    sending: false,
    error: "",
    atBottom: true,

    // startChat sets it. Reading the live rows here would make the state
    // depend on them, and the state is made once.
    seenAt: Number.MAX_SAFE_INTEGER,
    editingId: "",
    editDraft: "",
    editPicked: [],
    saving: false,
    deleting: null,
    deleteOpen: false,
    present: [data.me, ...data.present.filter((id) => id !== data.me)],
    typers: [],
    people: [...data.people],
    menuOpen: false,
    menuStart: 0,
    menuQuery: "",
    menuIndex: 0,
    loadingOlder: false,
  };
}

/** What an error says to the person. */
function said(err: unknown): string {
  const message = err instanceof Error ? err.message : "";

  return message !== "" ? message : "That did not go through. Try again.";
}

function composer(data: ChatData): HTMLTextAreaElement | null {
  return document.getElementById(composerId(data)) as HTMLTextAreaElement | null;
}

/** Puts the focus in the composer and leaves the page where it is. */
export function focusComposer(data: ChatData): void {
  composer(data)?.focus({ preventScroll: true });
}

/* Asks the server for the names of people the chat cannot name yet, once
   for each person. */
function learn(data: ChatData, ui: ChatUi, ids: string[]): void {
  const run = running.get(keyOf(data));

  if (!run) {
    return;
  }

  const unknown = ids.filter((id) => !ui.people.some((person) => person.id === id) && !run.asked.has(id));

  if (unknown.length === 0) {
    return;
  }

  for (const id of unknown) {
    run.asked.add(id);
  }

  try {
    for (const person of chatUsers(data.subject, unknown)) {
      if (!ui.people.some((known) => known.id === person.id)) {
        ui.people.push(person);
      }
    }
  } catch {
    // The names stay "Someone" until the page is read again.
  }
}

function stopTyping(data: ChatData, ui: ChatUi, userId: string): void {
  const run = running.get(keyOf(data));
  const index = ui.typers.indexOf(userId);

  if (run) {
    window.clearTimeout(run.typerTimers.get(userId));
    run.typerTimers.delete(userId);
  }

  if (index !== -1) {
    ui.typers.splice(index, 1);
  }
}

/* A signal from the server: who is viewing now, or one person typing. */
function onSignal(data: ChatData, ui: ChatUi, signal: ChatSignal): void {
  const run = running.get(keyOf(data));

  if (!run) {
    return;
  }

  if (signal.present) {
    ui.present = [data.me, ...signal.present.filter((id) => id !== data.me)];
    learn(data, ui, signal.present);
  }

  if (signal.typing && signal.typing !== data.me) {
    const userId = signal.typing;

    if (!ui.typers.includes(userId)) {
      ui.typers.push(userId);
    }

    window.clearTimeout(run.typerTimers.get(userId));
    run.typerTimers.set(userId, window.setTimeout(() => stopTyping(data, ui, userId), TYPING_SHOWN));
    learn(data, ui, [userId]);
  }
}

function listen(data: ChatData, ui: ChatUi, signals: Listener<ChatSignal>): void {
  signals.on("notify", (signal) => onSignal(data, ui, signal));
}

/* Marks the conversation read a moment after a message came into view,
   when the tab is shown and the newest message is in view. */
function readSoon(data: ChatData, ui: ChatUi): void {
  const run = running.get(keyOf(data));

  if (!run || !run.readDue || run.readTimer !== 0) {
    return;
  }

  run.readTimer = window.setTimeout(() => {
    run.readTimer = 0;

    if (!run.readDue || !ui.atBottom || document.visibilityState !== "visible") {
      return;
    }

    run.readDue = false;

    try {
      markRead(data.subject);
    } catch {
      run.readDue = true;
    }
  }, READ_AFTER);
}

/* Writes this page's "viewing now" row again, so the person stays listed. */
function stayViewing(data: ChatData): void {
  try {
    keepViewing(data.subject, data.signals.id);
  } catch {
    // The next write, 30 seconds on, lists the person again.
  }
}

/* A tab that is shown again reads what arrived while it was hidden, and
   writes its row at once, because a browser slows the timers of a hidden
   tab. */
function onVisibility(data: ChatData, ui: ChatUi): void {
  if (document.visibilityState === "visible") {
    stayViewing(data);
    readSoon(data, ui);
  }
}

/** Starts the chat when its element is on the page. */
export function startChat(data: ChatData, ui: ChatUi): void {
  const key = keyOf(data);

  if (running.has(key)) {
    return;
  }

  const run: Running = {
    typedAt: 0,
    typerTimers: new Map(),
    readTimer: 0,
    viewingTimer: window.setInterval(() => stayViewing(data), VIEWING_EVERY),
    readDue: data.unreadSince !== null,
    asked: new Set(),
    onVisibility: () => onVisibility(data, ui),
    openedAt: newest(data.messages),
  };

  running.set(key, run);
  ui.seenAt = run.openedAt;
  listen(data, ui, data.signals);
  document.addEventListener("visibilitychange", run.onVisibility);
  readSoon(data, ui);
}

/** Stops the chat when its element leaves the page. */
export function stopChat(data: ChatData): void {
  const key = keyOf(data);
  const run = running.get(key);

  if (!run) {
    return;
  }

  document.removeEventListener("visibilitychange", run.onVisibility);
  window.clearTimeout(run.readTimer);
  window.clearInterval(run.viewingTimer);

  for (const timer of run.typerTimers.values()) {
    window.clearTimeout(timer);
  }

  running.delete(key);
}

/* A message's row came onto the page: when the page opened, when it
   arrived, or when an earlier page was read. */
export function onLine(data: ChatData, ui: ChatUi, message: ChatMessage): void {
  const run = running.get(keyOf(data));

  learn(data, ui, [message.userId, ...mentionedIds(message.body)]);
  stopTyping(data, ui, message.userId);

  if (ui.atBottom) {
    ui.seenAt = Math.max(ui.seenAt, +message.createdAt);
  }

  // A message another person wrote after the page opened is unread until
  // it has been in view.
  if (run && message.userId !== data.me && +message.createdAt > run.openedAt) {
    run.readDue = true;
    readSoon(data, ui);
  }
}

/* The list says whether the newest message is in view. */
export function onBottom(data: ChatData, ui: ChatUi, atBottom: boolean): void {
  ui.atBottom = atBottom;

  if (atBottom) {
    ui.seenAt = Math.max(ui.seenAt, newest(data.messages));
    readSoon(data, ui);
  }
}

/** How many messages other people wrote that the reader has not had in view. */
export function newCount(messages: Iterable<ChatMessage>, seenAt: number, me: string): number {
  let count = 0;

  for (const message of messages) {
    if (message.userId !== me && message.deletedAt === null && +message.createdAt > seenAt) {
      count += 1;
    }
  }

  return count;
}

/** The people the mention list offers for what was typed after @: names that start with it first. */
export function offered(data: ChatData, query: string): ChatUser[] {
  const typed = query.toLowerCase();

  const matches = data.mentionable.filter((person) => {
    return person.id !== data.me && person.name.toLowerCase().includes(typed);
  });

  return matches
    .sort((a, b) => {
      const first = Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed));

      return first !== 0 ? first : a.name.localeCompare(b.name);
    })
    .slice(0, OFFERED);
}

/* Shows the mention list when the text before the caret ends in @ and the
   start of a name, and hides it otherwise. */
function trackMention(data: ChatData, ui: ChatUi, el: HTMLTextAreaElement): void {
  const before = el.value.slice(0, el.selectionStart ?? el.value.length);
  const hit = /(^|\s)@([^\s@]{0,30})$/.exec(before);

  if (!hit || offered(data, hit[2]).length === 0) {
    ui.menuOpen = false;

    return;
  }

  ui.menuQuery = hit[2];
  ui.menuStart = before.length - hit[2].length - 1;
  ui.menuIndex = ui.menuOpen ? Math.min(ui.menuIndex, offered(data, hit[2]).length - 1) : 0;
  ui.menuOpen = true;
}

/* Puts a person's name where the @ was typed and remembers whose id the
   name stands for. */
export function pickMention(data: ChatData, ui: ChatUi, person: ChatUser): void {
  const el = composer(data);

  if (!el) {
    return;
  }

  const head = el.value.slice(0, ui.menuStart);
  const tail = el.value.slice(el.selectionStart ?? el.value.length);
  const name = `@${person.name} `;

  ui.draft = head + name + tail;
  el.value = ui.draft;
  el.focus({ preventScroll: true });
  el.setSelectionRange(head.length + name.length, head.length + name.length);

  if (!ui.picked.some((each) => each.id === person.id)) {
    ui.picked.push({ id: person.id, name: person.name });
  }

  ui.menuOpen = false;
}

/* The composer's text changed: the mention list follows it, and the other
   pages are told this person is typing, at most once every two seconds. */
export function onDraftInput(data: ChatData, ui: ChatUi, e: Event): void {
  const el = e.target as HTMLTextAreaElement;
  const run = running.get(keyOf(data));

  ui.draft = el.value;
  ui.error = "";
  trackMention(data, ui, el);

  if (!run || el.value.trim() === "" || Date.now() - run.typedAt < TYPING_EVERY) {
    return;
  }

  run.typedAt = Date.now();

  try {
    sendTyping(data.subject);
  } catch {
    // Typing is only a hint. A refused one is dropped.
  }
}

/** Sends the draft. The text stays in the composer when the send is refused. */
export function send(data: ChatData, ui: ChatUi): void {
  const body = draftToBody(ui.draft, ui.picked);

  if (body === "" || ui.sending) {
    return;
  }

  if (body.length > MESSAGE_LIMIT) {
    ui.error = `A message holds at most ${MESSAGE_LIMIT} characters. This one has ${body.length}.`;

    return;
  }

  const draft = ui.draft;
  const picked = ui.picked;
  const run = running.get(keyOf(data));

  ui.sending = true;
  ui.error = "";
  ui.menuOpen = false;

  if (run) {
    run.typedAt = 0;
  }

  try {
    data.messages.insert(
      {
        userId: data.me,
        body,
        createdAt: new Date(),
        editedAt: null,
        deletedAt: null,
      },
      () => {
        ui.draft = "";
        ui.picked = [];
        ui.atBottom = true;
      },
    );
  } catch (err) {
    // What was typed since is kept after the text that was not sent.
    ui.draft = ui.draft === "" ? draft : `${draft}\n${ui.draft}`;
    ui.picked = [...picked, ...ui.picked];
    ui.error = said(err);
  }

  ui.sending = false;
  focusComposer(data);
}

/* Enter sends and Shift+Enter breaks the line. While the mention list is
   shown the arrows move in it, Enter and Tab pick, and Escape hides it. */
export function onComposerKey(data: ChatData, ui: ChatUi, e: KeyboardEvent): void {
  if (e.isComposing) {
    return;
  }

  const people = ui.menuOpen ? offered(data, ui.menuQuery) : [];

  if (people.length > 0) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      ui.menuIndex = (ui.menuIndex + (e.key === "ArrowDown" ? 1 : people.length - 1)) % people.length;

      return;
    }

    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pickMention(data, ui, people[ui.menuIndex] ?? people[0]);

      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      ui.menuOpen = false;

      return;
    }
  }

  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send(data, ui);
  }
}

/** Opens a message for editing, with each mention as @ and the person's name. */
export function startEdit(ui: ChatUi, message: ChatMessage): void {
  ui.editingId = message.id;
  ui.editDraft = plainText(message.body, ui.people);
  ui.editPicked = picksOf(message.body, ui.people);
  ui.error = "";
}

/** Closes the edit and returns to the composer. */
export function cancelEdit(data: ChatData, ui: ChatUi): void {
  ui.editingId = "";
  focusComposer(data);
}

/** Saves the edit. The edit stays open when it is refused. */
export function saveEdit(data: ChatData, ui: ChatUi, message: ChatMessage): void {
  const body = draftToBody(ui.editDraft, ui.editPicked);

  if (ui.saving) {
    return;
  }

  if (body === "") {
    ui.error = "A message needs some text. To remove it, delete it.";

    return;
  }

  if (body === message.body) {
    cancelEdit(data, ui);

    return;
  }

  ui.saving = true;
  ui.error = "";

  try {
    data.messages.update({ ...message, body, editedAt: new Date() }, () => {
      ui.editingId = "";
    });
  } catch (err) {
    ui.editingId = message.id;
    ui.error = said(err);
  }

  ui.saving = false;

  if (ui.editingId === "") {
    focusComposer(data);
  }
}

/* In an edit, Enter saves, Shift+Enter breaks the line and Escape cancels. */
export function onEditKey(data: ChatData, ui: ChatUi, message: ChatMessage, e: KeyboardEvent): void {
  if (e.isComposing) {
    return;
  }

  if (e.key === "Escape") {
    e.preventDefault();
    cancelEdit(data, ui);
  }

  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    saveEdit(data, ui, message);
  }
}

/** Opens the dialog that asks before a message is deleted. */
export function askDelete(ui: ChatUi, message: ChatMessage): void {
  ui.deleting = message;
  ui.deleteOpen = true;
  ui.error = "";
}

/** What the delete dialog asks: whose message, and when it was written. */
export function deleteTitle(data: ChatData, ui: ChatUi): string {
  const message = ui.deleting;

  if (message === null) {
    return "Delete this message?";
  }

  const whose = message.userId === data.me ? "your" : `${userName(ui.people, message.userId)}'s`;

  return `Delete ${whose} message from ${timeLabel(message.createdAt)}?`;
}

/* Deletes the message the dialog asked about. The dialog closes when the
   server has answered, and the focus returns to the composer. A refusal is
   shown under the composer. */
export function confirmDelete(e: MouseEvent, data: ChatData, ui: ChatUi): void {
  const message = ui.deleting;

  e.preventDefault();

  if (message === null || ui.saving) {
    return;
  }

  ui.saving = true;

  try {
    data.messages.update({ ...message, body: "", deletedAt: new Date() });
  } catch (err) {
    ui.error = said(err);
  }

  ui.saving = false;
  ui.deleteOpen = false;
}

/* Reads the page of messages before the oldest shown, and keeps the
   message the reader was looking at where it was. */
export async function loadOlder(data: ChatData, ui: ChatUi, e: Event): Promise<void> {
  const root = (e.target as HTMLElement).closest(".work-chat");
  const viewport = root?.querySelector<HTMLElement>(".message-list-viewport");
  const first = root?.querySelector<HTMLElement>(".work-chat-line");

  if (!viewport || !first || ui.loadingOlder) {
    return;
  }

  const before = first.getBoundingClientRect().top;

  ui.loadingOlder = true;

  try {
    await data.messages.moreAsync();
    await new Promise((done) => requestAnimationFrame(done));
    viewport.scrollTop += first.getBoundingClientRect().top - before;
  } catch (err) {
    ui.error = said(err);
  }

  ui.loadingOlder = false;
}

/* Takes the reader to the newest message. The control that was pressed is
   put away, so the focus moves to the composer, or to the list of messages
   for a person who cannot write. */
export function toNewest(data: ChatData, ui: ChatUi, e: Event): void {
  const list = (e.target as HTMLElement).closest(".work-chat")?.querySelector<HTMLElement>(".message-list-viewport");

  ui.atBottom = true;

  if (composer(data)) {
    focusComposer(data);
  } else {
    list?.focus({ preventScroll: true });
  }
}
