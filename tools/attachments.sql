-- SPDX-License-Identifier: Apache-2.0
-- FormCraft attachment tables for the PostgreSQL backend (server/postgres.mjs), for a parent table part (org, id) in
-- schema demo. Copy and rename for your own tables; tools/schema-from-db.mjs finds them by their shape.
--
-- One image per part in a table of its own, not on the part row: a history trigger on part would otherwise copy the whole
-- image on every change of a note. The generator spots the table: same key as the parent and a bytea column data; with a
-- thumbnail column (thumb) it becomes an image field, without one a file field.
set search_path = demo;

create table if not exists part_image (
  org     text not null,
  id      text not null,
  data    bytea not null,              -- the original image as such
  mime    text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  thumb   bytea,                       -- thumbnail made by the browser (at most 320 px, webp or jpeg)
  width   integer,
  height  integer,
  bytes   integer not null,
  sha256  text not null,
  name    text,                        -- original file name
  changed timestamptz not null default now(),
  who     text,
  primary key (org, id),
  foreign key (org, id) references part (org, id) on update cascade on delete cascade
);

-- An attached file (zip, csv …) the same way: a field of type file, the allowed kinds in the schema (types).
create table if not exists part_file (
  org     text not null,
  id      text not null,
  data    bytea not null,
  mime    text not null,
  bytes   integer not null,
  sha256  text not null,
  name    text,
  changed timestamptz not null default now(),
  who     text,
  primary key (org, id),
  foreign key (org, id) references part (org, id) on update cascade on delete cascade
);
