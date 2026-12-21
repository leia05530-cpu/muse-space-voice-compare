import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const voicePrefs = sqliteTable("voice_prefs", {
  voiceUri: text("voice_uri").primaryKey(),
  name: text("name").notNull(),
  lang: text("lang").notNull(),
  favorite: integer("favorite").notNull().default(0),
  rating: integer("rating").notNull().default(0),
  note: text("note").notNull().default(""),
  playCount: integer("play_count").notNull().default(0),
  wins: integer("wins").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const scripts = sqliteTable("scripts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  text: text("text").notNull(),
  isExample: integer("is_example").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const compareRounds = sqliteTable("compare_rounds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  aName: text("a_name").notNull(),
  bName: text("b_name").notNull(),
  winnerName: text("winner_name").notNull(),
  scriptText: text("script_text").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
