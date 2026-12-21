import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq, sql } from "drizzle-orm";
import * as schema from "./schema";

const EXAMPLES = [
  { title: "示例 · 开场白", text: "大家好，欢迎来到今天的节目。今天我们来聊一个特别有意思的话题，保证让你听完有收获。" },
  { title: "示例 · 产品介绍", text: "这款产品最大的特点，就是简单、好用、不费劲。三分钟上手，剩下的时间都留给生活。" },
  { title: "示例 · 故事旁白", text: "那天傍晚，风很轻，街道上的人慢慢少了。他站在路口，忽然想起很多年前的那个约定。" },
  { title: "示例 · English", text: "Hello everyone, welcome back. Today we are going to try something new, and I think you are going to love it." },
];

async function ensureSeed(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const seeded = await db.select().from(schema.settings).where(eq(schema.settings.key, "seeded"));
  if (seeded.length === 0) {
    await db.batch([
      db.insert(schema.settings).values({ key: "seeded", value: "1" }),
      db.insert(schema.scripts).values(EXAMPLES.map((e) => ({ ...e, isExample: 1 }))),
    ]);
  }
}

const prefOut = z.object({
  voiceUri: z.string(), name: z.string(), lang: z.string(),
  favorite: z.boolean(), rating: z.number(), note: z.string(),
  playCount: z.number(), wins: z.number(),
});

export const Actions = {
  getState: defineAction({
    description: "读取收藏评分备注、台词库、设置与 AB 对比记录；首次打开写入可清空的示例台词。",
    request: z.object({}),
    response: z.object({
      prefs: z.array(prefOut),
      scripts: z.array(z.object({ id: z.number(), title: z.string(), text: z.string(), isExample: z.boolean() })),
      settings: z.object({
        rate: z.number(), pitch: z.number(), volume: z.number(),
        scriptText: z.string(), aUri: z.string(), bUri: z.string(),
      }),
      rounds: z.array(z.object({
        id: z.number(), aName: z.string(), bName: z.string(), winnerName: z.string(),
        scriptText: z.string(), createdAt: z.string(),
      })),
    }),
    async handler(ctx) {
      await ensureSeed(ctx);
      const db = ctx.db<typeof schema>();
      const prefs = await db.select().from(schema.voicePrefs).orderBy(desc(schema.voicePrefs.updatedAt));
      const scriptRows = await db.select().from(schema.scripts).orderBy(asc(schema.scripts.id));
      const settingRows = await db.select().from(schema.settings);
      const map = new Map(settingRows.map((r) => [r.key, r.value]));
      const num = (k: string, d: number) => { const v = Number(map.get(k)); return Number.isFinite(v) && map.has(k) ? v : d; };
      const rounds = await db.select().from(schema.compareRounds).orderBy(desc(schema.compareRounds.id)).limit(30);
      return {
        prefs: prefs.map((p) => ({
          voiceUri: p.voiceUri, name: p.name, lang: p.lang, favorite: p.favorite === 1,
          rating: p.rating, note: p.note, playCount: p.playCount, wins: p.wins,
        })),
        scripts: scriptRows.map((s) => ({ id: s.id, title: s.title, text: s.text, isExample: s.isExample === 1 })),
        settings: {
          rate: num("rate", 1), pitch: num("pitch", 1), volume: num("volume", 1),
          scriptText: map.get("scriptText") ?? EXAMPLES[0]!.text,
          aUri: map.get("aUri") ?? "", bUri: map.get("bUri") ?? "",
        },
        rounds: rounds.map((r) => ({
          id: r.id, aName: r.aName, bName: r.bName, winnerName: r.winnerName,
          scriptText: r.scriptText, createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  savePref: defineAction({
    description: "保存某个音色的收藏、评分或备注。",
    request: z.object({
      voiceUri: z.string().min(1).max(500), name: z.string().min(1).max(200), lang: z.string().max(50),
      favorite: z.boolean(), rating: z.number().int().min(0).max(5), note: z.string().max(300),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.voicePrefs).values({
        voiceUri: args.voiceUri, name: args.name, lang: args.lang,
        favorite: args.favorite ? 1 : 0, rating: args.rating, note: args.note, updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: schema.voicePrefs.voiceUri,
        set: { name: args.name, lang: args.lang, favorite: args.favorite ? 1 : 0, rating: args.rating, note: args.note, updatedAt: new Date() },
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordPlay: defineAction({
    description: "记录一次试听播放，累加该音色的试听次数。",
    request: z.object({ voiceUri: z.string().min(1).max(500), name: z.string().min(1).max(200), lang: z.string().max(50) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.voicePrefs).values({
        voiceUri: args.voiceUri, name: args.name, lang: args.lang, playCount: 1, updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: schema.voicePrefs.voiceUri,
        set: { playCount: sql`${schema.voicePrefs.playCount} + 1`, updatedAt: new Date() },
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveScript: defineAction({
    description: "新增或更新一条台词（id 为空时新增）。",
    request: z.object({
      id: z.number().int().positive().nullable(),
      title: z.string().trim().min(1, "请填写台词标题").max(60),
      text: z.string().trim().min(1, "请填写台词内容").max(2000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.id) {
        await db.update(schema.scripts).set({ title: args.title, text: args.text, isExample: 0 }).where(eq(schema.scripts.id, args.id));
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const [row] = await db.insert(schema.scripts).values({ title: args.title, text: args.text }).returning();
      ctx.invalidateQueries();
      return { id: row?.id ?? 0 };
    },
  }),

  deleteScript: defineAction({
    description: "删除一条台词。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.scripts).where(eq(schema.scripts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearExamples: defineAction({
    description: "一键清空全部示例台词，保留自己保存的台词。",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.scripts).where(eq(schema.scripts.isExample, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveSettings: defineAction({
    description: "保存语速、音调、音量、当前台词与 AB 音色选择。",
    request: z.object({
      rate: z.number().min(0.5).max(2), pitch: z.number().min(0).max(2), volume: z.number().min(0).max(1),
      scriptText: z.string().max(2000), aUri: z.string().max(500), bUri: z.string().max(500),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const entries: [string, string][] = [
        ["rate", String(args.rate)], ["pitch", String(args.pitch)], ["volume", String(args.volume)],
        ["scriptText", args.scriptText], ["aUri", args.aUri], ["bUri", args.bUri],
      ];
      for (const [key, value] of entries) {
        await db.insert(schema.settings).values({ key, value })
          .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
      }
      return { ok: true };
    },
  }),

  recordRound: defineAction({
    description: "记录一轮 AB 对比的胜出音色，并给胜者累加胜场。",
    request: z.object({
      aUri: z.string().max(500), aName: z.string().min(1).max(200), aLang: z.string().max(50),
      bUri: z.string().max(500), bName: z.string().min(1).max(200), bLang: z.string().max(50),
      winner: z.enum(["a", "b"]), scriptText: z.string().max(2000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const w = args.winner === "a"
        ? { uri: args.aUri, name: args.aName, lang: args.aLang }
        : { uri: args.bUri, name: args.bName, lang: args.bLang };
      await db.insert(schema.compareRounds).values({
        aName: args.aName, bName: args.bName, winnerName: w.name, scriptText: args.scriptText,
      });
      if (w.uri) {
        await db.insert(schema.voicePrefs).values({
          voiceUri: w.uri, name: w.name, lang: w.lang, wins: 1, updatedAt: new Date(),
        }).onConflictDoUpdate({
          target: schema.voicePrefs.voiceUri,
          set: { wins: sql`${schema.voicePrefs.wins} + 1`, updatedAt: new Date() },
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearRounds: defineAction({
    description: "清空 AB 对比记录。",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.compareRounds);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
