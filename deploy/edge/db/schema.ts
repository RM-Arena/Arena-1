import {integer,sqliteTable,text,index,uniqueIndex} from 'drizzle-orm/sqlite-core';

// Room state is changed with a revision guard. Match IDs are fresh on every
// start and never reused even after a six-character room code expires.
export const rooms=sqliteTable('arena_rooms',{
  code:text('code').primaryKey(),
  revision:integer('revision').notNull(),
  expires:integer('expires').notNull(),
  state:text('state').notNull(),
},t=>[index('room_expiry').on(t.expires)]);
export const actions=sqliteTable('arena_actions',{
  id:integer('id').primaryKey({autoIncrement:true}),
  game:text('game').notNull(),
  seat:text('seat').notNull(),
  tick:integer('tick').notNull(),
  seq:integer('seq').notNull(),
  payload:text('payload').notNull(),
  expires:integer('expires').notNull()
},t=>[index('game_steps').on(t.game,t.id),uniqueIndex('game_seat_tick').on(t.game,t.seat,t.tick),index('action_expiry').on(t.expires)]);
