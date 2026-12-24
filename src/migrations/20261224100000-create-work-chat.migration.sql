-- create work chat
--
-- A conversation on a record of the app, in its own schema. The record is
-- the conversation's subject: subjectKind is a word the app chooses, such as
-- deal or invoice, and subjectId is the record's id. No table holds a
-- conversation: a subject has one from its first message.
--
-- workChat.messages is what people wrote. workChat.mentions is who a message
-- names. workChat.followers is one row for each person who follows a
-- subject, with the count of what they have not read. workChat.viewers is
-- one row for each open page that shows a subject now.
--
-- A column that ends in At is an instant. Every statement can run twice
-- without error, and names only the workChat schema.

create schema if not exists workChat;

create or replace function workChat.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

-- An instant as the browser's row holds a Date: the millisecond, and the
-- microseconds after it, which keep rows written in one millisecond in the
-- order Postgres sorts them. Null stays null.
create or replace function workChat.dateJson(at timestamptz)
returns json
language sql
immutable
as $$
  select case
    when at is null then null
    else json_build_object(
      '$type', 'Date',
      '$value', floor(extract(epoch from at) * 1000)::bigint,
      '$micros', extract(microseconds from at)::bigint % 1000
    )
  end;
$$;

create table if not exists workChat.messages (
  id uuid primary key default uuidGenerateV7(),

  -- When the message was written. The functions write the clock's time, not
  -- the transaction's, so two messages of one transaction keep their order.
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The record the message is about: a word the app chooses and the
  -- record's id in the app's own table. A plain id the app fills and not a
  -- foreign key, because the record is not this package's.
  subjectKind text not null,
  subjectId uuid not null,

  -- The person who wrote the message, a row of the app's users, such as
  -- auth.users. A plain id the app fills and not a foreign key.
  userId uuid not null,

  -- The text as it was typed, with line breaks. A mention is in the text as
  -- <@ and the person's id and >, and has a row in workChat.mentions. The
  -- text of a deleted message is removed, and an empty body is exactly that.
  body text not null,

  -- When the text was last changed by its author. Null is never.
  editedAt timestamptz,

  -- When the message was deleted. Null is not deleted. A deleted message
  -- keeps its row, so the messages around it still read in order.
  deletedAt timestamptz,

  constraint messagesSubjectKind check (subjectKind ~ '^[a-z][a-z0-9-]{0,39}$'),

  -- A message has text of at most 4000 characters until it is deleted, and
  -- none after.
  constraint messagesBody check (
    (deletedAt is null and btrim(body) <> '' and char_length(body) <= 4000)
    or (deletedAt is not null and body = '')
  ),
  constraint messagesEdited check (editedAt >= createdAt)
);

-- One page of a subject's messages, the newest first, as the chat reads it.
create index if not exists messagesSubject
  on workChat.messages (subjectKind, subjectId, createdAt desc, id desc);

-- How many messages a person wrote in the last minute, for the limit.
create index if not exists messagesUserIdCreatedAt
  on workChat.messages (userId, createdAt);

create or replace trigger messagesTouchUpdatedAt
  before update on workChat.messages
  for each row execute function workChat.touchUpdatedAt();

create table if not exists workChat.mentions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- A mention is part of its message.
  messageId uuid not null references workChat.messages (id) on delete cascade,

  -- The person the message names, a row of the app's users. A plain id the
  -- app fills and not a foreign key.
  userId uuid not null,

  -- A message names a person once, however often the text does.
  constraint mentionsMessageIdUserId unique (messageId, userId)
);

create index if not exists mentionsUserId on workChat.mentions (userId);

create or replace trigger mentionsTouchUpdatedAt
  before update on workChat.mentions
  for each row execute function workChat.touchUpdatedAt();

create table if not exists workChat.followers (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The person who follows the subject, a row of the app's users. A plain
  -- id the app fills and not a foreign key.
  userId uuid not null,
  subjectKind text not null,
  subjectId uuid not null,

  -- When the person last had the conversation open.
  lastReadAt timestamptz not null default now(),

  -- How many messages other people wrote since lastReadAt, and how many
  -- messages since then name this person. They are counts of rows of
  -- messages and mentions, kept by the triggers below in the transaction
  -- that writes those rows, so that a badge is one row sent to one person
  -- and no page counts again. `elements man recipes/unread-counts`
  -- describes the pattern.
  unread integer not null default 0,
  unreadMentions integer not null default 0,

  constraint followersSubjectKind check (subjectKind ~ '^[a-z][a-z0-9-]{0,39}$'),
  constraint followersUnread check (unread >= 0),
  constraint followersUnreadMentions check (unreadMentions >= 0),

  -- A person follows a subject once. The index also serves every query
  -- that reads one person's rows.
  constraint followersUserSubject unique (userId, subjectKind, subjectId)
);

-- The followers of one subject, which each new message counts for.
create index if not exists followersSubject
  on workChat.followers (subjectKind, subjectId);

create or replace trigger followersTouchUpdatedAt
  before update on workChat.followers
  for each row execute function workChat.touchUpdatedAt();

create table if not exists workChat.viewers (
  -- The id of the open page's listener, which Elements gives each page view.
  -- A person with two tabs open has two rows.
  listenerId text primary key,
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  subjectKind text not null,
  subjectId uuid not null,

  -- The person viewing, a row of the app's users. A plain id the app fills
  -- and not a foreign key.
  userId uuid not null,

  -- The app machine that holds the page's connection. A machine that
  -- starts removes the rows it left when it stopped.
  host text not null,

  constraint viewersSubjectKind check (subjectKind ~ '^[a-z][a-z0-9-]{0,39}$'),
  constraint viewersHostGiven check (host <> '')
);

create index if not exists viewersSubject on workChat.viewers (subjectKind, subjectId);

create index if not exists viewersHost on workChat.viewers (host);

create or replace trigger viewersTouchUpdatedAt
  before update on workChat.viewers
  for each row execute function workChat.touchUpdatedAt();

-- A new message is unread for every follower of its subject but its author.
-- A message that is deleted is no longer unread for the followers who had
-- not read it.
--
-- The follower rows are locked in the order of their ids before they are
-- changed. Two people who write on one subject at once each change the
-- other's row, and taking the rows in one order is what keeps the two
-- transactions from waiting on each other in a circle.
create or replace function workChat.messagesCountUnread()
returns trigger
language plpgsql
as $$
declare
  r record;
begin
  r := coalesce(new, old);

  perform 1
     from workChat.followers
    where subjectKind = r.subjectKind
      and subjectId = r.subjectId
      and userId <> r.userId
    order by id
      for update;

  if tg_op = 'INSERT' then
    update workChat.followers
       set unread = unread + 1
     where subjectKind = new.subjectKind
       and subjectId = new.subjectId
       and userId <> new.userId;
  elsif tg_op = 'DELETE' or (old.deletedAt is null and new.deletedAt is not null) then
    update workChat.followers
       set unread = unread - 1
     where subjectKind = old.subjectKind
       and subjectId = old.subjectId
       and userId <> old.userId
       and lastReadAt < old.createdAt
       and unread > 0;
  end if;

  return null;
end;
$$;

create or replace trigger messagesCountUnreadTrigger
  after insert or update or delete on workChat.messages
  for each row execute function workChat.messagesCountUnread();

-- A mention is unread for the person it names, when that person follows the
-- subject. The functions make the person a follower before they write the
-- mention. A mention that is removed is no longer unread.
create or replace function workChat.mentionsCountUnread()
returns trigger
language plpgsql
as $$
declare
  m record;
begin
  if tg_op = 'INSERT' then
    select subjectKind, subjectId, userId into m
      from workChat.messages
     where id = new.messageId;

    update workChat.followers
       set unreadMentions = unreadMentions + 1
     where subjectKind = m.subjectKind
       and subjectId = m.subjectId
       and userId = new.userId
       and userId <> m.userId;
  else
    select subjectKind, subjectId, userId into m
      from workChat.messages
     where id = old.messageId;

    -- The message is gone when the delete of a conversation removed it.
    if found then
      update workChat.followers
         set unreadMentions = unreadMentions - 1
       where subjectKind = m.subjectKind
         and subjectId = m.subjectId
         and userId = old.userId
         and userId <> m.userId
         and lastReadAt < old.createdAt
         and unreadMentions > 0;
    end if;
  end if;

  return null;
end;
$$;

create or replace trigger mentionsCountUnreadTrigger
  after insert or delete on workChat.mentions
  for each row execute function workChat.mentionsCountUnread();

-- Sends each written message to the open pages of its subject, whoever
-- wrote it: the chat, a job, the app's own code or psql. The channel is the
-- one the package's LiveTable of messages reads.
create or replace function workChat.messagesNotify()
returns trigger
language plpgsql
as $$
declare
  r record;
  payload text;
begin
  r := coalesce(new, old);

  payload := json_build_object(
    'op', lower(tg_op),
    'data', json_build_object(
      'id', r.id,
      'createdAt', workChat.dateJson(r.createdAt),
      'subjectKind', r.subjectKind,
      'subjectId', r.subjectId,
      'userId', r.userId,
      'body', r.body,
      'editedAt', workChat.dateJson(r.editedAt),
      'deletedAt', workChat.dateJson(r.deletedAt)
    )
  )::text;

  -- NOTIFY takes under 8000 bytes. A larger row goes as its id, and each
  -- app machine reads the row.
  if octet_length(payload) >= 8000 then
    payload := json_build_object('op', lower(tg_op), 'id', r.id)::text;
  end if;

  perform pg_notify(channel_name('work_chat_messages'), payload);

  return r;
end;
$$;

create or replace trigger messagesNotifyTrigger
  after insert or update or delete on workChat.messages
  for each row execute function workChat.messagesNotify();

-- Sends each changed follower row to the pages of its own person, so a
-- badge follows the count. The channel is the one the package's LiveTable
-- of followers reads.
create or replace function workChat.followersNotify()
returns trigger
language plpgsql
as $$
declare
  r record;
begin
  r := coalesce(new, old);

  perform pg_notify(
    channel_name('work_chat_followers'),
    json_build_object(
      'op', lower(tg_op),
      'data', json_build_object(
        'id', r.id,
        'userId', r.userId,
        'subjectKind', r.subjectKind,
        'subjectId', r.subjectId,
        'lastReadAt', workChat.dateJson(r.lastReadAt),
        'unread', r.unread,
        'unreadMentions', r.unreadMentions
      )
    )::text
  );

  return r;
end;
$$;

create or replace trigger followersNotifyTrigger
  after insert or update or delete on workChat.followers
  for each row execute function workChat.followersNotify();
