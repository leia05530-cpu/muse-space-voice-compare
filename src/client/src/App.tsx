import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
type State = ApiResponse<typeof api, "getState">;
type Pref = State["prefs"][number];
type Tab = "voices" | "compare" | "scripts" | "rank";

const langLabel = (lang: string) => {
  const l = lang.toLowerCase();
  if (l.startsWith("zh")) return "中文";
  if (l.startsWith("en")) return "English";
  if (l.startsWith("ja")) return "日本語";
  if (l.startsWith("ko")) return "한국어";
  if (l.startsWith("fr")) return "Français";
  if (l.startsWith("de")) return "Deutsch";
  if (l.startsWith("es")) return "Español";
  return lang || "未知";
};

function Wave({ active }: { active: boolean }) {
  return (
    <span className="flex h-5 items-center gap-[3px]" aria-hidden="true">
      {[0.5, 0.9, 0.65, 1, 0.55, 0.85, 0.45].map((h, i) => (
        <span key={i} className={active ? "wave-bar" : ""}
          style={{ height: `${h * 20}px`, width: 3, borderRadius: 2, background: "var(--mint)", animationDelay: `${i * 0.11}s`, opacity: active ? 1 : 0.35 }} />
      ))}
    </span>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const [tab, setTab] = useState<Tab>("voices");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [supported] = useState(() => typeof window !== "undefined" && "speechSynthesis" in window);
  const [playingUri, setPlayingUri] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  // 本地输入覆盖层：未改动时直接用服务器保存值
  const [rateL, setRateL] = useState<number | null>(null);
  const [pitchL, setPitchL] = useState<number | null>(null);
  const [volumeL, setVolumeL] = useState<number | null>(null);
  const [scriptL, setScriptL] = useState<string | null>(null);
  const [aUriL, setAUriL] = useState<string | null>(null);
  const [bUriL, setBUriL] = useState<string | null>(null);

  const s = state.data?.settings;
  const rate = rateL ?? s?.rate ?? 1;
  const pitch = pitchL ?? s?.pitch ?? 1;
  const volume = volumeL ?? s?.volume ?? 1;
  const scriptText = scriptL ?? s?.scriptText ?? "";
  const aUri = aUriL ?? s?.aUri ?? "";
  const bUri = bUriL ?? s?.bUri ?? "";

  const [search, setSearch] = useState("");
  const [langFilter, setLangFilter] = useState("全部");
  const [favOnly, setFavOnly] = useState(false);
  const [sort, setSort] = useState("默认");
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [openNote, setOpenNote] = useState<string | null>(null);

  const [scriptTitle, setScriptTitle] = useState("");
  const [scriptBody, setScriptBody] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [scriptError, setScriptError] = useState("");

  const loadVoices = useCallback(() => {
    if (!supported) return;
    const list = window.speechSynthesis.getVoices();
    setVoices([...list].sort((x, y) => x.lang.localeCompare(y.lang) || x.name.localeCompare(y.name)));
  }, [supported]);

  useEffect(() => {
    loadVoices();
    if (!supported) return;
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    const t1 = setTimeout(loadVoices, 300);
    const t2 = setTimeout(loadVoices, 1200);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
      clearTimeout(t1); clearTimeout(t2);
      window.speechSynthesis.cancel();
    };
  }, [loadVoices, supported]);

  const saveSettings = useMutation({
    mutationFn: (v: { rate: number; pitch: number; volume: number; scriptText: string; aUri: string; bUri: string }) => api.saveSettings(v),
    onError: () => {},
  });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueSave = useCallback((next: Partial<{ rate: number; pitch: number; volume: number; scriptText: string; aUri: string; bUri: string }>) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveSettings.mutate({ rate, pitch, volume, scriptText, aUri, bUri, ...next });
    }, 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate, pitch, volume, scriptText, aUri, bUri]);

  const prefMap = useMemo(() => new Map((state.data?.prefs ?? []).map((p) => [p.voiceUri, p])), [state.data]);
  const prefOf = (v: SpeechSynthesisVoice): Pref =>
    prefMap.get(v.voiceURI) ?? { voiceUri: v.voiceURI, name: v.name, lang: v.lang, favorite: false, rating: 0, note: "", playCount: 0, wins: 0 };

  const savePref = useMutation({
    mutationFn: (v: { voiceUri: string; name: string; lang: string; favorite: boolean; rating: number; note: string }) => api.savePref(v),
    onSuccess: invalidate,
    onError: () => setNotice("保存失败，请重试。"),
  });
  const recordPlay = useMutation({
    mutationFn: (v: { voiceUri: string; name: string; lang: string }) => api.recordPlay(v),
    onSuccess: invalidate, onError: () => {},
  });

  const speak = useCallback((voice: SpeechSynthesisVoice, onDone?: () => void) => {
    if (!supported) { setNotice("当前浏览器不支持语音合成，换 Chrome / Edge / Safari 再试。"); return; }
    const text = scriptText.trim();
    if (!text) { setNotice("先在上方填一句台词，再点试听。"); return; }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice; u.lang = voice.lang; u.rate = rate; u.pitch = pitch; u.volume = volume;
    u.onend = () => { setPlayingUri(null); onDone?.(); };
    u.onerror = () => { setPlayingUri(null); onDone?.(); };
    setPlayingUri(voice.voiceURI);
    setNotice(`正在用「${voice.name}」试听…`);
    recordPlay.mutate({ voiceUri: voice.voiceURI, name: voice.name, lang: voice.lang });
    window.speechSynthesis.speak(u);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, scriptText, rate, pitch, volume]);

  const stop = () => { if (supported) window.speechSynthesis.cancel(); setPlayingUri(null); setNotice("已停止。"); };

  const playQueue = (list: SpeechSynthesisVoice[]) => {
    const [first, ...rest] = list;
    if (!first) { setNotice("没有可连播的音色，先收藏几个吧。"); return; }
    speak(first, () => { if (rest.length) playQueue(rest); });
  };

  const langs = useMemo(() => ["全部", ...Array.from(new Set(voices.map((v) => langLabel(v.lang))))], [voices]);
  const shown = useMemo(() => {
    let list = voices.filter((v) =>
      (langFilter === "全部" || langLabel(v.lang) === langFilter) &&
      (!favOnly || prefMap.get(v.voiceURI)?.favorite) &&
      (v.name + v.lang).toLowerCase().includes(search.trim().toLowerCase()));
    if (sort === "评分") list = [...list].sort((x, y) => (prefMap.get(y.voiceURI)?.rating ?? 0) - (prefMap.get(x.voiceURI)?.rating ?? 0));
    if (sort === "试听次数") list = [...list].sort((x, y) => (prefMap.get(y.voiceURI)?.playCount ?? 0) - (prefMap.get(x.voiceURI)?.playCount ?? 0));
    if (sort === "胜场") list = [...list].sort((x, y) => (prefMap.get(y.voiceURI)?.wins ?? 0) - (prefMap.get(x.voiceURI)?.wins ?? 0));
    return list;
  }, [voices, langFilter, favOnly, search, sort, prefMap]);

  const voiceA = voices.find((v) => v.voiceURI === aUri);
  const voiceB = voices.find((v) => v.voiceURI === bUri);
  const prefs = state.data?.prefs ?? [];
  const favCount = prefs.filter((p) => p.favorite).length;
  const ratedCount = prefs.filter((p) => p.rating > 0).length;
  const scripts = state.data?.scripts ?? [];
  const hasExamples = scripts.some((x) => x.isExample);
  const rankList = prefs.filter((p) => p.favorite || p.rating > 0 || p.wins > 0)
    .sort((x, y) => y.rating - x.rating || y.wins - x.wins || y.playCount - x.playCount);

  const recordRound = useMutation({
    mutationFn: (winner: "a" | "b") => api.recordRound({
      aUri, aName: voiceA?.name ?? "A", aLang: voiceA?.lang ?? "",
      bUri, bName: voiceB?.name ?? "B", bLang: voiceB?.lang ?? "",
      winner, scriptText,
    }),
    onSuccess: (_d, winner) => { invalidate(); setNotice(`已记录：${winner === "a" ? voiceA?.name : voiceB?.name} 胜出这一轮。`); },
    onError: () => setNotice("记录失败，请重试。"),
  });
  const saveScript = useMutation({
    mutationFn: () => api.saveScript({ id: editingId, title: scriptTitle.trim(), text: scriptBody.trim() }),
    onSuccess: () => { invalidate(); setScriptTitle(""); setScriptBody(""); setEditingId(null); setScriptError(""); setNotice("台词已保存。"); },
    onError: () => setScriptError("保存失败，请重试。"),
  });
  const deleteScript = useMutation({ mutationFn: (id: number) => api.deleteScript({ id }), onSuccess: invalidate, onError: () => setNotice("删除失败。") });
  const clearExamples = useMutation({ mutationFn: () => api.clearExamples({}), onSuccess: () => { invalidate(); setNotice("示例台词已清空。"); }, onError: () => setNotice("清空失败。") });
  const clearRounds = useMutation({ mutationFn: () => api.clearRounds({}), onSuccess: invalidate, onError: () => setNotice("清空失败。") });

  const slider = (label: string, value: number, min: number, max: number, step: number, fmt: string, onChange: (v: number) => void) => (
    <label className="flex-1 min-w-[92px]">
      <span className="flex justify-between text-xs text-[var(--dim)]"><span>{label}</span>
        <span className="font-mono text-[var(--text)]">{fmt}</span></span>
      <input aria-label={label} type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} className="w-full" />
    </label>
  );

  const stars = (v: SpeechSynthesisVoice, p: Pref) => (
    <span className="flex" role="group" aria-label={`${v.name} 评分`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" aria-label={`给 ${v.name} 打 ${n} 星`}
          onClick={() => savePref.mutate({ voiceUri: v.voiceURI, name: v.name, lang: v.lang, favorite: p.favorite, rating: p.rating === n ? 0 : n, note: p.note })}
          className="px-0.5 text-lg leading-none" style={{ color: n <= p.rating ? "var(--amber)" : "var(--border)", minHeight: 32 }}>
          ★
        </button>
      ))}
    </span>
  );

  const voiceCard = (v: SpeechSynthesisVoice) => {
    const p = prefOf(v);
    const playing = playingUri === v.voiceURI;
    return (
      <article key={v.voiceURI} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
        <div className="flex items-start gap-3">
          <button type="button" aria-label={playing ? `停止 ${v.name}` : `试听 ${v.name}`}
            onClick={() => (playing ? stop() : speak(v))}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg text-white"
            style={{ background: playing ? "var(--mint)" : "var(--accent)" }}>
            {playing ? "■" : "▶"}
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{v.name}</p>
            <p className="mt-0.5 flex flex-wrap gap-1.5 text-xs text-[var(--dim)]">
              <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 font-mono">{v.lang}</span>
              <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5">{langLabel(v.lang)}</span>
              {v.default && <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5">浏览器默认</span>}
              <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5">{v.localService ? "本地音色" : "在线音色"}</span>
              {p.playCount > 0 && <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5">试听 {p.playCount} 次</span>}
              {p.wins > 0 && <span className="rounded-full px-2 py-0.5" style={{ background: "var(--surface2)", color: "var(--mint)" }}>AB 胜 {p.wins} 场</span>}
            </p>
          </div>
          <Wave active={playing} />
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <button type="button" aria-label={p.favorite ? `取消收藏 ${v.name}` : `收藏 ${v.name}`}
            onClick={() => savePref.mutate({ voiceUri: v.voiceURI, name: v.name, lang: v.lang, favorite: !p.favorite, rating: p.rating, note: p.note })}
            className="rounded-full border border-[var(--border)] px-3 text-sm"
            style={{ color: p.favorite ? "var(--accent)" : "var(--dim)" }}>
            {p.favorite ? "♥ 已收藏" : "♡ 收藏"}
          </button>
          {stars(v, p)}
          <button type="button" aria-label={`把 ${v.name} 设为 A`} onClick={() => { setAUriL(v.voiceURI); queueSave({ aUri: v.voiceURI }); setNotice(`A 已设为「${v.name}」，去 AB 对比页开打。`); }}
            className="rounded-full border border-[var(--border)] px-3 text-sm" style={{ color: aUri === v.voiceURI ? "var(--mint)" : "var(--dim)" }}>设为 A</button>
          <button type="button" aria-label={`把 ${v.name} 设为 B`} onClick={() => { setBUriL(v.voiceURI); queueSave({ bUri: v.voiceURI }); setNotice(`B 已设为「${v.name}」，去 AB 对比页开打。`); }}
            className="rounded-full border border-[var(--border)] px-3 text-sm" style={{ color: bUri === v.voiceURI ? "var(--mint)" : "var(--dim)" }}>设为 B</button>
          <button type="button" aria-label={`备注 ${v.name}`} onClick={() => setOpenNote(openNote === v.voiceURI ? null : v.voiceURI)}
            className="rounded-full border border-[var(--border)] px-3 text-sm text-[var(--dim)]">{p.note ? "备注 ✎" : "加备注"}</button>
        </div>
        {p.note && openNote !== v.voiceURI && <p className="mt-2 text-sm text-[var(--dim)]">「{p.note}」</p>}
        {openNote === v.voiceURI && (
          <div className="mt-2.5 flex gap-2">
            <input {...FIELDS.savePref.note} aria-label={`${v.name} 的备注`} placeholder="比如：适合旁白、略带播音腔…"
              value={noteDrafts[v.voiceURI] ?? p.note}
              onChange={(e) => setNoteDrafts((d) => ({ ...d, [v.voiceURI]: e.target.value }))}
              className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-sm" />
            <button type="button" onClick={() => {
              savePref.mutate({ voiceUri: v.voiceURI, name: v.name, lang: v.lang, favorite: p.favorite, rating: p.rating, note: (noteDrafts[v.voiceURI] ?? p.note).trim() });
              setOpenNote(null); setNotice("备注已保存。");
            }} className="shrink-0 rounded-xl px-4 text-sm font-semibold text-white" style={{ background: "var(--accent)" }}>保存备注</button>
          </div>
        )}
      </article>
    );
  };

  const abSide = (side: "a" | "b", voice: SpeechSynthesisVoice | undefined, uri: string, setUri: (u: string) => void) => (
    <div className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
      <p className="font-mono text-2xl font-bold" style={{ color: side === "a" ? "var(--accent)" : "var(--mint)" }}>{side.toUpperCase()}</p>
      <label className="mt-1 block text-xs text-[var(--dim)]">{side.toUpperCase()} 音色
        <select aria-label={`选择 ${side.toUpperCase()} 音色`} value={uri}
          onChange={(e) => { setUri(e.target.value); queueSave(side === "a" ? { aUri: e.target.value } : { bUri: e.target.value }); }}
          className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2 text-sm text-[var(--text)]">
          <option value="">— 请选择 —</option>
          {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name}（{v.lang}）</option>)}
        </select>
      </label>
      <button type="button" disabled={!voice} onClick={() => voice && speak(voice)}
        className="mt-3 w-full rounded-xl py-2.5 font-semibold text-white disabled:opacity-40"
        style={{ background: side === "a" ? "var(--accent)" : "var(--mint)" }}>
        ▶ 听 {side.toUpperCase()}
      </button>
      <button type="button" disabled={!voiceA || !voiceB || recordRound.isPending}
        onClick={() => recordRound.mutate(side)}
        className="mt-2 w-full rounded-xl border border-[var(--border)] py-2.5 text-sm font-semibold disabled:opacity-40">
        {side.toUpperCase()} 胜出
      </button>
      {voice && <p className="mt-2 text-xs text-[var(--dim)]">试听 {prefOf(voice).playCount} 次 · AB 胜 {prefOf(voice).wins} 场{prefOf(voice).rating ? ` · ★${prefOf(voice).rating}` : ""}</p>}
    </div>
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-3xl px-4 pb-10">
        {/* 试听台 */}
        <section className="pt-4">
          <div className="flex items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">声音试听对比库</h1>
              <p className="mt-1 text-sm text-[var(--dim)]">同一句台词，逐个音色听过去，收藏打分，AB 定胜负。</p>
            </div>
            <Wave active={playingUri !== null} />
          </div>

          <div className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <label htmlFor="script" className="text-sm font-semibold">试听台词</label>
            <textarea {...FIELDS.saveSettings.scriptText} id="script" aria-label="试听台词" rows={3}
              placeholder="粘贴或输入你的台词，所有音色都念这一句…"
              value={scriptText}
              onChange={(e) => { setScriptL(e.target.value); queueSave({ scriptText: e.target.value }); }}
              className="mt-2 w-full resize-y rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3 text-base leading-relaxed" />
            <div className="mt-1 flex items-center justify-between text-xs text-[var(--dim)]">
              <span>{scriptText.length} / 2000 字</span>
              <span className="flex gap-2">
                <button type="button" onClick={() => { setScriptL(""); queueSave({ scriptText: "" }); }} className="px-2 underline">清空台词</button>
                <button type="button" onClick={() => setTab("scripts")} className="px-2 underline">从台词库选</button>
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
              {slider("语速", rate, 0.5, 2, 0.05, `${rate.toFixed(2)}×`, (v) => { setRateL(v); queueSave({ rate: v }); })}
              {slider("音调", pitch, 0, 2, 0.05, pitch.toFixed(2), (v) => { setPitchL(v); queueSave({ pitch: v }); })}
              {slider("音量", volume, 0, 1, 0.05, `${Math.round(volume * 100)}%`, (v) => { setVolumeL(v); queueSave({ volume: v }); })}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={stop} className="rounded-xl border border-[var(--border)] px-4 py-2 text-sm font-semibold">■ 停止</button>
              <button type="button" onClick={() => playQueue(voices.filter((v) => prefMap.get(v.voiceURI)?.favorite))}
                className="rounded-xl border border-[var(--border)] px-4 py-2 text-sm font-semibold">▶ 依次试听收藏（{favCount}）</button>
              <button type="button" onClick={() => { setRateL(1); setPitchL(1); setVolumeL(1); queueSave({ rate: 1, pitch: 1, volume: 1 }); }}
                className="rounded-xl border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]">参数重置</button>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-4 gap-2 text-center">
            {[[`${voices.length}`, "浏览器音色"], [`${favCount}`, "已收藏"], [`${ratedCount}`, "已评分"], [`${state.data?.rounds.length ?? 0}`, "AB 记录"]].map(([n, label]) => (
              <div key={label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-2.5">
                <p className="font-mono text-lg font-bold">{n}</p>
                <p className="text-xs text-[var(--dim)]">{label}</p>
              </div>
            ))}
          </div>
          {notice && <p role="status" className="mt-3 rounded-xl bg-[var(--surface2)] px-3 py-2 text-sm">{notice}</p>}
          {state.isPending && <p className="mt-3 text-sm text-[var(--dim)]">正在读取你的收藏与台词…</p>}
          {state.error && <p className="mt-3 text-sm" style={{ color: "var(--accent)" }}>读取保存数据失败，试听仍可用；刷新页面重试。</p>}
        </section>

        {/* 页签 */}
        <nav className="sticky top-0 z-10 -mx-4 mt-5 bg-[var(--bg)] px-4 py-2" aria-label="功能页签">
          <div className="flex rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1">
            {([["voices", "音色库"], ["compare", "AB 对比"], ["scripts", "台词库"], ["rank", "收藏榜"]] as [Tab, string][]).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}
                className="flex-1 rounded-xl py-2 text-sm font-semibold"
                style={tab === key ? { background: "var(--accent)", color: "#fff" } : { color: "var(--dim)" }}>
                {label}
              </button>
            ))}
          </div>
        </nav>

        {tab === "voices" && (
          <section className="mt-2">
            {!supported && (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm">
                当前浏览器不支持语音合成（speechSynthesis）。请用 Chrome、Edge 或 Safari 打开，音色列表会自动出现。
              </div>
            )}
            {supported && voices.length === 0 && (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm">
                <p>暂时没检测到可用音色。音色由浏览器和操作系统提供，有些浏览器需要等几秒才加载完。</p>
                <button type="button" onClick={loadVoices} className="mt-3 rounded-xl px-4 py-2 font-semibold text-white" style={{ background: "var(--accent)" }}>重新检测音色</button>
              </div>
            )}
            {voices.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label="搜索音色" placeholder="搜索音色名或语言…" value={search} onChange={(e) => setSearch(e.target.value)}
                    className="min-w-[160px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm" />
                  <label className="text-sm text-[var(--dim)]">排序
                    <select aria-label="音色排序" value={sort} onChange={(e) => setSort(e.target.value)}
                      className="ml-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]">
                      {["默认", "评分", "试听次数", "胜场"].map((o) => <option key={o}>{o}</option>)}
                    </select>
                  </label>
                  <button type="button" aria-pressed={favOnly} onClick={() => setFavOnly(!favOnly)}
                    className="rounded-xl border border-[var(--border)] px-3 text-sm"
                    style={{ color: favOnly ? "var(--accent)" : "var(--dim)", background: "var(--surface)" }}>
                    {favOnly ? "♥ 只看收藏" : "♡ 只看收藏"}
                  </button>
                  <button type="button" onClick={loadVoices} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--dim)]">刷新音色</button>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {langs.map((l) => (
                    <button key={l} type="button" aria-pressed={langFilter === l} onClick={() => setLangFilter(l)}
                      className="rounded-full border border-[var(--border)] px-3 text-sm"
                      style={langFilter === l ? { background: "var(--text)", color: "var(--bg)" } : { background: "var(--surface)", color: "var(--dim)" }}>
                      {l} {l === "全部" ? voices.length : voices.filter((v) => langLabel(v.lang) === l).length}
                    </button>
                  ))}
                </div>
                <p className="mt-3 text-xs text-[var(--dim)]">显示 {shown.length} / {voices.length} 个音色 · 点 ▶ 用上方台词试听</p>
                <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                  {shown.map(voiceCard)}
                </div>
                {shown.length === 0 && <p className="mt-4 text-sm text-[var(--dim)]">没有符合条件的音色，换个筛选试试。</p>}
              </>
            )}
          </section>
        )}

        {tab === "compare" && (
          <section className="mt-2">
            <p className="text-sm text-[var(--dim)]">选两个音色，念同一句台词；听完点胜出，胜场会记到收藏榜。也可以在音色库里点「设为 A / 设为 B」。</p>
            <div className="mt-3 flex gap-2.5">
              {abSide("a", voiceA, aUri, setAUriL)}
              {abSide("b", voiceB, bUri, setBUriL)}
            </div>
            <button type="button" disabled={!voiceA || !voiceB}
              onClick={() => { if (voiceA && voiceB) speak(voiceA, () => speak(voiceB)); }}
              className="mt-3 w-full rounded-2xl py-3 font-bold text-white disabled:opacity-40" style={{ background: "var(--accent)" }}>
              ▶ 连播 A → B
            </button>
            <button type="button" disabled={!voiceA || !voiceB}
              onClick={() => { const tmp = aUri; setAUriL(bUri); setBUriL(tmp); queueSave({ aUri: bUri, bUri: tmp }); }}
              className="mt-2 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-sm font-semibold disabled:opacity-40">
              A / B 互换
            </button>

            <h2 className="mt-6 text-base font-bold">对比记录</h2>
            {(state.data?.rounds.length ?? 0) === 0 && <p className="mt-2 text-sm text-[var(--dim)]">还没有记录。选好 A、B 连播一轮，再点胜出。</p>}
            <ul className="mt-2 grid gap-2">
              {(state.data?.rounds ?? []).map((r) => (
                <li key={r.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm">
                  <p><span className="font-semibold" style={{ color: "var(--mint)" }}>{r.winnerName}</span>
                    <span className="text-[var(--dim)]"> 胜出 · {r.aName} vs {r.bName}</span></p>
                  <p className="mt-1 line-clamp-2 text-[var(--dim)]">台词：{r.scriptText || "（空）"}</p>
                  <p className="mt-1 font-mono text-xs text-[var(--dim)]">{new Date(r.createdAt).toLocaleString()}</p>
                </li>
              ))}
            </ul>
            {(state.data?.rounds.length ?? 0) > 0 && (
              <button type="button" onClick={() => clearRounds.mutate()} className="mt-3 text-sm text-[var(--dim)] underline">清空对比记录</button>
            )}
          </section>
        )}

        {tab === "scripts" && (
          <section className="mt-2">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 className="font-bold">{editingId ? "编辑台词" : "保存新台词"}</h2>
              <label className="mt-3 block text-sm">标题
                <input {...FIELDS.saveScript.title} aria-label="台词标题" placeholder="比如：片头开场、产品卖点…"
                  value={scriptTitle} onChange={(e) => setScriptTitle(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3" />
              </label>
              <label className="mt-3 block text-sm">内容
                <textarea {...FIELDS.saveScript.text} aria-label="台词内容" rows={3} placeholder="要念的台词全文…"
                  value={scriptBody} onChange={(e) => setScriptBody(e.target.value)}
                  className="mt-1 w-full resize-y rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3" />
              </label>
              {scriptError && <p className="mt-2 text-sm" style={{ color: "var(--accent)" }}>{scriptError}</p>}
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={saveScript.isPending} onClick={() => {
                  if (!scriptTitle.trim()) { setScriptError("请先填台词标题。"); return; }
                  if (!scriptBody.trim()) { setScriptError("请先填台词内容。"); return; }
                  saveScript.mutate();
                }} className="rounded-xl px-5 py-2.5 font-semibold text-white disabled:opacity-50" style={{ background: "var(--accent)" }}>
                  {editingId ? "保存修改" : "保存台词"}
                </button>
                <button type="button" onClick={() => { setScriptTitle("我的台词"); setScriptBody(scriptText); }}
                  className="rounded-xl border border-[var(--border)] px-4 py-2.5 text-sm">把当前试听台词填进来</button>
                {editingId && (
                  <button type="button" onClick={() => { setEditingId(null); setScriptTitle(""); setScriptBody(""); }}
                    className="rounded-xl border border-[var(--border)] px-4 py-2.5 text-sm text-[var(--dim)]">取消编辑</button>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between">
              <h2 className="font-bold">台词库（{scripts.length}）</h2>
              {hasExamples && (
                <button type="button" onClick={() => clearExamples.mutate()} className="text-sm underline" style={{ color: "var(--accent)" }}>
                  一键清空示例
                </button>
              )}
            </div>
            {scripts.length === 0 && <p className="mt-2 text-sm text-[var(--dim)]">台词库是空的，在上面保存你的第一条台词。</p>}
            <ul className="mt-2 grid gap-2.5">
              {scripts.map((sc) => (
                <li key={sc.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
                  <p className="font-semibold">{sc.title}
                    {sc.isExample && <span className="ml-2 rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs font-normal text-[var(--dim)]">示例</span>}
                  </p>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{sc.text}</p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button type="button" onClick={() => { setScriptL(sc.text); queueSave({ scriptText: sc.text }); setTab("voices"); setNotice(`已载入台词「${sc.title}」，点音色 ▶ 试听。`); }}
                      className="rounded-full px-4 py-1.5 text-sm font-semibold text-white" style={{ background: "var(--accent)" }}>用这条试听</button>
                    <button type="button" aria-label={`编辑台词 ${sc.title}`}
                      onClick={() => { setEditingId(sc.id); setScriptTitle(sc.title); setScriptBody(sc.text); }}
                      className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm">编辑</button>
                    <button type="button" aria-label={`删除台词 ${sc.title}`} onClick={() => deleteScript.mutate(sc.id)}
                      className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm text-[var(--dim)]">删除</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {tab === "rank" && (
          <section className="mt-2">
            <p className="text-sm text-[var(--dim)]">按评分、AB 胜场、试听次数排序。换浏览器后音色可能对不上，记录仍保留。</p>
            {rankList.length === 0 && (
              <div className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm">
                还没有收藏或评分。去音色库点 ♡ 收藏、打星，或打一轮 AB 对比，这里就会有榜单。
                <button type="button" onClick={() => setTab("voices")} className="mt-3 block rounded-xl px-4 py-2 font-semibold text-white" style={{ background: "var(--accent)" }}>去音色库</button>
              </div>
            )}
            <ol className="mt-3 grid gap-2.5">
              {rankList.map((p, i) => {
                const v = voices.find((x) => x.voiceURI === p.voiceUri);
                return (
                  <li key={p.voiceUri} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
                    <span className="w-7 text-center font-mono text-lg font-bold" style={{ color: i < 3 ? "var(--amber)" : "var(--dim)" }}>{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{p.favorite ? "♥ " : ""}{p.name}</p>
                      <p className="text-xs text-[var(--dim)]">
                        {p.lang} · {p.rating ? `★${p.rating}` : "未评分"} · AB 胜 {p.wins} 场 · 试听 {p.playCount} 次
                        {!v && " · 当前浏览器无此音色"}
                      </p>
                      {p.note && <p className="mt-0.5 text-sm text-[var(--dim)]">「{p.note}」</p>}
                    </div>
                    {v && (
                      <button type="button" aria-label={`试听 ${p.name}`} onClick={() => (playingUri === v.voiceURI ? stop() : speak(v))}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white"
                        style={{ background: playingUri === v.voiceURI ? "var(--mint)" : "var(--accent)" }}>
                        {playingUri === v.voiceURI ? "■" : "▶"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        <footer className="mt-8 text-center text-xs leading-relaxed text-[var(--dim)]">
          音色由当前浏览器与操作系统提供，不同设备列表不同；收藏、评分、备注与台词保存在本空间。
        </footer>
      </main>
    </div>
  );
}
