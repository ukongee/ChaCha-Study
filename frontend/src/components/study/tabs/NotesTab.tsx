"use client";

/**
 * 페이지별 메모.
 *
 * - 메모는 페이지에 붙는다 (0 = 문서 전체). 왼쪽 페이지 레일에서 어느 페이지에
 *   어떤 종류의 메모를 남겼는지 한눈에 보인다.
 * - 종류: 필기 / 핵심 / 질문 / 시험 — 코넬 노트의 "필기 + 단서(질문) + 요약" 구조를
 *   페이지 단위로 옮긴 것. 질문은 해결 체크가 가능하고, 모아보기에서 복습한다.
 * - 페이지를 고르면 왼쪽 PDF 뷰어도 그 페이지로 이동한다 (PDF 연동).
 *
 * 저장: 기존 notes.content 컬럼에 버전 있는 JSON으로 저장한다 (DB 변경 없음).
 *       예전 자유 텍스트 메모는 "전체" 메모 한 개로 자동 이전된다.
 */

import { useState, useEffect, useRef, useMemo, useCallback, Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Loader2, Check, AlertCircle, ChevronLeft, ChevronRight, FileText, PenLine, Star,
  HelpCircle, Target, Trash2, Search, Copy, LayoutList, Rows3, Link2,
} from "lucide-react";
import { toast } from "sonner";
import apiClient from "@/lib/api/client";
import { documentsApi } from "@/lib/api/documents.api";

// ── 데이터 모델 ─────────────────────────────────────────────────────────────
type Tag = "note" | "key" | "question" | "exam";

interface Memo {
  id: string;
  page: number; // 0 = 문서 전체
  tag: Tag;
  text: string;
  done?: boolean;
  createdAt: string;
}

interface NotesDocV2 {
  v: 2;
  memos: Memo[];
}

function parseNotes(raw: string): Memo[] {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as NotesDocV2;
      if (parsed?.v === 2 && Array.isArray(parsed.memos)) return parsed.memos;
    } catch { /* 예전 텍스트 메모가 우연히 {로 시작한 경우 */ }
  }
  // 예전 자유 텍스트 메모 → "전체" 메모 하나로 이전
  return [{ id: newId(), page: 0, tag: "note", text: trimmed, createdAt: new Date().toISOString() }];
}

function serialize(memos: Memo[]): string {
  return JSON.stringify({ v: 2, memos } satisfies NotesDocV2);
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ── 종류별 스타일 ───────────────────────────────────────────────────────────
const TAGS: Record<Tag, {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  dot: string;
  chip: string;
  chipOn: string;
  card: string;
  hint: string;
}> = {
  note: {
    label: "필기", icon: PenLine, dot: "bg-[#8B96B0]",
    chip: "text-[#5B6887] border-[#D1D9F0] hover:bg-[#F0F4FF]",
    chipOn: "bg-[#5B6887] text-white border-[#5B6887]",
    card: "border-l-[#8B96B0]",
    hint: "강의 내용을 내 말로 정리",
  },
  key: {
    label: "핵심", icon: Star, dot: "bg-[#1A3FAA]",
    chip: "text-[#1A3FAA] border-[#A8B8E8] hover:bg-[#EEF2FF]",
    chipOn: "bg-[#1A3FAA] text-white border-[#1A3FAA]",
    card: "border-l-[#1A3FAA]",
    hint: "꼭 기억할 정의·개념",
  },
  question: {
    label: "질문", icon: HelpCircle, dot: "bg-amber-500",
    chip: "text-amber-700 border-amber-200 hover:bg-amber-50",
    chipOn: "bg-amber-500 text-white border-amber-500",
    card: "border-l-amber-400",
    hint: "모르는 것 · 스스로 낼 문제",
  },
  exam: {
    label: "시험", icon: Target, dot: "bg-rose-500",
    chip: "text-rose-600 border-rose-200 hover:bg-rose-50",
    chipOn: "bg-rose-500 text-white border-rose-500",
    card: "border-l-rose-400",
    hint: "교수님 강조 · 출제 예상",
  },
};
const TAG_ORDER: Tag[] = ["note", "key", "question", "exam"];

// ── 인라인 렌더링 (**굵게**) ────────────────────────────────────────────────
function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") && p.length > 4
          ? <strong key={i} className="font-semibold text-[#0F1729]">{p.slice(2, -2)}</strong>
          : <Fragment key={i}>{p}</Fragment>
      )}
    </>
  );
}

function pageLabel(page: number) {
  return page === 0 ? "전체" : `${page}p`;
}

function timeLabel(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ── 메모 카드 ───────────────────────────────────────────────────────────────
function MemoCard({
  memo, onChange, onDelete,
}: {
  memo: Memo;
  onChange: (patch: Partial<Memo>) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memo.text);
  const t = TAGS[memo.tag];
  const Icon = t.icon;

  function commit() {
    const text = draft.trim();
    if (text && text !== memo.text) onChange({ text });
    if (!text) setDraft(memo.text);
    setEditing(false);
  }

  return (
    <div className={`group bg-white rounded-xl border border-[#E3E8F5] border-l-4 ${t.card} px-4 py-3 shadow-[0_1px_2px_rgba(15,23,41,0.04)] hover:shadow-md transition-shadow`}>
      <div className="flex items-center gap-2 mb-1.5">
        {memo.tag === "question" ? (
          <button
            onClick={() => onChange({ done: !memo.done })}
            className={`flex items-center gap-1 text-xs font-semibold ${memo.done ? "text-green-600" : "text-amber-600"}`}
            title={memo.done ? "미해결로 되돌리기" : "해결됨으로 표시"}
          >
            <span className={`w-4 h-4 rounded border flex items-center justify-center ${memo.done ? "bg-green-500 border-green-500" : "border-amber-400"}`}>
              {memo.done && <Check className="w-3 h-3 text-white" />}
            </span>
            {memo.done ? "해결" : "질문"}
          </button>
        ) : (
          <span className="flex items-center gap-1 text-xs font-semibold text-[#5B6887]">
            <Icon className="w-3.5 h-3.5" /> {t.label}
          </span>
        )}
        <span className="text-[11px] text-[#B0BAD0]">{timeLabel(memo.createdAt)}</span>
        <div className="ml-auto flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
          {TAG_ORDER.filter((k) => k !== memo.tag).map((k) => {
            const I = TAGS[k].icon;
            return (
              <button key={k} onClick={() => onChange({ tag: k })} title={`${TAGS[k].label}(으)로 바꾸기`}
                className="p-1 rounded text-[#B0BAD0] hover:text-[#1A3FAA] hover:bg-[#EEF2FF]">
                <I className="w-3.5 h-3.5" />
              </button>
            );
          })}
          <button onClick={onDelete} title="삭제" className="p-1 rounded text-[#B0BAD0] hover:text-red-500 hover:bg-red-50">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {editing ? (
        <textarea
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); }
            if (e.key === "Escape") { setDraft(memo.text); setEditing(false); }
          }}
          rows={Math.min(8, Math.max(2, draft.split("\n").length))}
          className="w-full resize-none rounded-lg border border-[#A8B8E8] px-2.5 py-1.5 text-[15px] text-[#1A2050] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#1A3FAA]/20"
        />
      ) : (
        <p
          onClick={() => { setDraft(memo.text); setEditing(true); }}
          className={`text-[15px] leading-relaxed whitespace-pre-wrap cursor-text ${memo.done ? "text-[#8B96B0] line-through" : "text-[#1A2050]"}`}
          title="클릭해서 수정"
        >
          <Inline text={memo.text} />
        </p>
      )}
    </div>
  );
}

// ── 메인 ────────────────────────────────────────────────────────────────────
type SaveState = "idle" | "saving" | "saved" | "error";
type View = "pages" | "review";

interface Props {
  documentId: string;
  pageCount?: number;
  /** 왼쪽 PDF 뷰어를 해당 페이지로 이동 */
  onJumpToPage?: (page: number) => void;
}

export default function NotesTab({ documentId, pageCount = 0, onJumpToPage }: Props) {
  const [memos, setMemos] = useState<Memo[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [view, setView] = useState<View>("pages");
  const [page, setPage] = useState(1);
  const [onlyWithMemos, setOnlyWithMemos] = useState(false);
  const [syncPdf, setSyncPdf] = useState<boolean>(() =>
    typeof window === "undefined" ? true : localStorage.getItem("chacha_notes_sync_pdf") !== "0"
  );

  const [draft, setDraft] = useState("");
  const [draftTag, setDraftTag] = useState<Tag>("note");

  const [reviewTag, setReviewTag] = useState<Tag | "all" | "open">("all");
  const [query, setQuery] = useState("");

  const composerRef = useRef<HTMLTextAreaElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["notes", documentId],
    queryFn: () => documentsApi.getNotes(documentId),
    refetchOnWindowFocus: false,
  });

  // 페이지 제목: 요약이 있으면 페이지별 제목을 레일에 표시
  const { data: pageTitles } = useQuery({
    queryKey: ["summary-page-titles", documentId],
    queryFn: async () => {
      const res = await apiClient.get(`/api/ai/${documentId}/summary`);
      const map: Record<number, string> = {};
      for (const p of (res.data?.pages ?? []) as { page: number; title?: string }[]) {
        if (p?.page && p.title) map[p.page] = p.title;
      }
      return map;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  // 서버 데이터 최초 반영 (render 중 상태 조정 패턴)
  const [loadedFrom, setLoadedFrom] = useState<typeof data>(undefined);
  if (data && data !== loadedFrom) {
    setLoadedFrom(data);
    if (loadedFrom === undefined) {
      const initial = parseNotes(data.content);
      setMemos(initial);
      // 마지막으로 메모한 페이지에서 시작
      const last = [...initial].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (last) setPage(last.page);
    }
  }

  // ── 저장 ────────────────────────────────────────────────────────────────
  const save = useCallback(async (text: string) => {
    setSaveState("saving");
    try {
      await documentsApi.saveNotes(documentId, text);
      if (pending.current === text) pending.current = null;
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }, [documentId]);

  useEffect(() => {
    const flush = () => {
      if (pending.current !== null) {
        if (timer.current) clearTimeout(timer.current);
        void documentsApi.saveNotes(documentId, pending.current).catch(() => {});
        pending.current = null;
      }
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [documentId]);

  function commit(next: Memo[]) {
    setMemos(next);
    const text = serialize(next);
    pending.current = text;
    setSaveState("idle");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(text), 700);
  }

  // ── 파생 데이터 ─────────────────────────────────────────────────────────
  const byPage = useMemo(() => {
    const m = new Map<number, Memo[]>();
    for (const memo of memos) {
      const arr = m.get(memo.page) ?? [];
      arr.push(memo);
      m.set(memo.page, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return m;
  }, [memos]);

  const totalPages = Math.max(pageCount, ...memos.map((m) => m.page), 1);
  const railPages = useMemo(() => {
    const all = [0, ...Array.from({ length: totalPages }, (_, i) => i + 1)];
    return onlyWithMemos ? all.filter((p) => byPage.has(p)) : all;
  }, [totalPages, onlyWithMemos, byPage]);

  const counts = useMemo(() => {
    const c = { all: memos.length, open: 0, note: 0, key: 0, question: 0, exam: 0 };
    for (const m of memos) {
      c[m.tag]++;
      if (m.tag === "question" && !m.done) c.open++;
    }
    return c;
  }, [memos]);

  const pagesWithMemos = byPage.size - (byPage.has(0) ? 1 : 0);

  // ── 동작 ────────────────────────────────────────────────────────────────
  function goToPage(p: number, opts: { jump?: boolean } = {}) {
    const clamped = Math.min(Math.max(p, 0), totalPages);
    setPage(clamped);
    setView("pages");
    if (clamped > 0 && (opts.jump ?? syncPdf)) onJumpToPage?.(clamped);
    requestAnimationFrame(() => {
      railRef.current?.querySelector(`[data-page="${clamped}"]`)?.scrollIntoView({ block: "nearest" });
    });
  }

  function addMemo() {
    const text = draft.trim();
    if (!text) return;
    commit([...memos, { id: newId(), page, tag: draftTag, text, createdAt: new Date().toISOString() }]);
    setDraft("");
    composerRef.current?.focus();
  }

  function updateMemo(id: string, patch: Partial<Memo>) {
    commit(memos.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }

  function deleteMemo(id: string) {
    const removed = memos.find((m) => m.id === id);
    const next = memos.filter((m) => m.id !== id);
    commit(next);
    if (removed) {
      toast("메모를 삭제했습니다.", {
        action: { label: "되돌리기", onClick: () => commit([...next, removed]) },
      });
    }
  }

  function toggleSync() {
    const next = !syncPdf;
    setSyncPdf(next);
    localStorage.setItem("chacha_notes_sync_pdf", next ? "1" : "0");
  }

  async function copyAll() {
    const lines: string[] = [];
    for (const p of [...byPage.keys()].sort((a, b) => a - b)) {
      lines.push(`## ${p === 0 ? "전체" : `${p}페이지`}${pageTitles?.[p] ? ` — ${pageTitles[p]}` : ""}`);
      for (const m of byPage.get(p)!) {
        const prefix = m.tag === "question" ? (m.done ? "- [x] ❓ " : "- [ ] ❓ ") : `- [${TAGS[m.tag].label}] `;
        lines.push(prefix + m.text.replace(/\n/g, "\n  "));
      }
      lines.push("");
    }
    await navigator.clipboard.writeText(lines.join("\n"));
    toast.success("모든 메모를 마크다운으로 복사했습니다.");
  }

  // ── 렌더 ────────────────────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D1D9F0] bg-white shrink-0">
          <h2 className="text-base font-bold text-[#0F1729]">메모</h2>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <img src="/chacha.webp" alt="차차" className="w-16 h-16 object-contain animate-pulse" />
          <p className="text-[#5B6887] text-base font-medium">불러오는 중...</p>
        </div>
      </div>
    );
  }

  const pageMemos = byPage.get(page) ?? [];

  const reviewList = memos
    .filter((m) =>
      reviewTag === "all" ? true : reviewTag === "open" ? m.tag === "question" && !m.done : m.tag === reviewTag
    )
    .filter((m) => !query.trim() || m.text.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt));

  return (
    <div className="flex flex-col h-full bg-[#F7F9FE]">
      {/* 헤더 */}
      <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-[#D1D9F0] bg-white shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h2 className="text-base font-bold text-[#0F1729] shrink-0">메모</h2>
          <div className="flex rounded-lg bg-[#F0F4FF] p-0.5 text-sm shrink-0">
            <button
              onClick={() => setView("pages")}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition ${view === "pages" ? "bg-white text-[#1A3FAA] shadow-sm" : "text-[#5B6887]"}`}
            >
              <Rows3 className="w-3.5 h-3.5" /> 페이지별
            </button>
            <button
              onClick={() => setView("review")}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition ${view === "review" ? "bg-white text-[#1A3FAA] shadow-sm" : "text-[#5B6887]"}`}
            >
              <LayoutList className="w-3.5 h-3.5" /> 모아보기
              {counts.open > 0 && (
                <span className="ml-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-white text-[11px] leading-[18px] text-center">
                  {counts.open}
                </span>
              )}
            </button>
          </div>
          <span className="text-xs text-[#8B96B0] truncate hidden md:inline">
            {memos.length > 0 ? `${pagesWithMemos}개 페이지 · 메모 ${memos.length}개` : ""}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-sm text-[#8B96B0] font-medium shrink-0">
          {saveState === "saving" ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> 저장 중</>
          ) : saveState === "saved" ? (
            <><Check className="w-4 h-4 text-green-500" /> 저장됨</>
          ) : saveState === "error" ? (
            <button onClick={() => save(serialize(memos))} className="flex items-center gap-1 text-red-500 hover:underline">
              <AlertCircle className="w-4 h-4" /> 저장 실패 · 재시도
            </button>
          ) : null}
        </div>
      </div>

      {view === "pages" ? (
        <div className="flex-1 flex overflow-hidden">
          {/* 페이지 레일 */}
          <aside className="w-48 shrink-0 border-r border-[#E3E8F5] bg-white flex flex-col">
            <div className="px-3 py-2 border-b border-[#EEF2FF] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#8B96B0]">페이지</span>
              <label className="flex items-center gap-1 text-[11px] text-[#8B96B0] cursor-pointer select-none">
                <input type="checkbox" checked={onlyWithMemos} onChange={(e) => setOnlyWithMemos(e.target.checked)} className="accent-[#1A3FAA] w-3 h-3" />
                메모만
              </label>
            </div>
            <div ref={railRef} className="flex-1 overflow-y-auto py-1">
              {railPages.length === 0 && (
                <p className="px-3 py-4 text-xs text-[#B0BAD0]">아직 메모한 페이지가 없어요.</p>
              )}
              {railPages.map((p) => {
                const list = byPage.get(p) ?? [];
                const active = p === page;
                const tags = TAG_ORDER.filter((t) => list.some((m) => m.tag === t));
                const openQ = list.some((m) => m.tag === "question" && !m.done);
                return (
                  <button
                    key={p}
                    data-page={p}
                    onClick={() => goToPage(p)}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-left transition border-l-2 ${
                      active ? "bg-[#EEF2FF] border-[#1A3FAA]" : "border-transparent hover:bg-[#F7F9FE]"
                    }`}
                  >
                    <span className={`w-9 shrink-0 text-xs tabular-nums ${active ? "font-bold text-[#1A3FAA]" : list.length ? "font-semibold text-[#3B4A6B]" : "text-[#B0BAD0]"}`}>
                      {pageLabel(p)}
                    </span>
                    <span className={`flex-1 min-w-0 truncate text-xs ${list.length ? "text-[#3B4A6B]" : "text-[#B0BAD0]"}`}>
                      {p === 0 ? "문서 전체 메모" : pageTitles?.[p] ?? ""}
                    </span>
                    {list.length > 0 && (
                      <span className="flex items-center gap-0.5 shrink-0">
                        {tags.map((t) => (
                          <span key={t} className={`w-1.5 h-1.5 rounded-full ${TAGS[t].dot} ${t === "question" && !openQ ? "opacity-30" : ""}`} />
                        ))}
                        <span className="ml-1 text-[10px] font-semibold text-[#8B96B0] tabular-nums">{list.length}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* 선택한 페이지 */}
          <section className="flex-1 min-w-0 flex flex-col">
            <div className="px-5 pt-4 pb-3 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[#8B96B0]">{page === 0 ? "문서 전체" : `${page} / ${totalPages} 페이지`}</p>
                <h3 className="text-lg font-bold text-[#0F1729] truncate">
                  {page === 0 ? "전체 메모" : pageTitles?.[page] ?? `${page}페이지`}
                </h3>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {page > 0 && onJumpToPage && (
                  <>
                    <button
                      onClick={toggleSync}
                      title="페이지를 바꾸면 PDF도 함께 이동"
                      className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium border transition ${
                        syncPdf ? "text-[#1A3FAA] border-[#A8B8E8] bg-[#EEF2FF]" : "text-[#8B96B0] border-[#D1D9F0]"
                      }`}
                    >
                      <Link2 className="w-3.5 h-3.5" /> PDF 연동
                    </button>
                    {!syncPdf && (
                      <button
                        onClick={() => onJumpToPage(page)}
                        className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-[#5B6887] border border-[#D1D9F0] hover:bg-[#F0F4FF]"
                      >
                        <FileText className="w-3.5 h-3.5" /> PDF에서 보기
                      </button>
                    )}
                  </>
                )}
                <button onClick={() => goToPage(page - 1)} disabled={page <= 0} aria-label="이전 페이지"
                  className="p-1.5 rounded-md text-[#5B6887] hover:bg-[#EEF2FF] disabled:opacity-30">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button onClick={() => goToPage(page + 1)} disabled={page >= totalPages} aria-label="다음 페이지"
                  className="p-1.5 rounded-md text-[#5B6887] hover:bg-[#EEF2FF] disabled:opacity-30">
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 작성 */}
            <div className="mx-5 mb-3 rounded-xl border border-[#D1D9F0] bg-white focus-within:border-[#1A3FAA] focus-within:ring-2 focus-within:ring-[#1A3FAA]/10 transition">
              <textarea
                ref={composerRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); addMemo(); }
                }}
                rows={Math.min(6, Math.max(2, draft.split("\n").length))}
                placeholder={`${page === 0 ? "문서 전체" : `${page}페이지`}에 ${TAGS[draftTag].label} 메모 — ${TAGS[draftTag].hint}`}
                className="w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[15px] text-[#1A2050] placeholder-[#B0BAD0] leading-relaxed focus:outline-none"
              />
              <div className="flex items-center gap-1.5 px-3 pb-2.5">
                {TAG_ORDER.map((k) => {
                  const I = TAGS[k].icon;
                  const on = draftTag === k;
                  return (
                    <button key={k} onClick={() => setDraftTag(k)}
                      className={`flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium transition ${on ? TAGS[k].chipOn : TAGS[k].chip}`}>
                      <I className="w-3 h-3" /> {TAGS[k].label}
                    </button>
                  );
                })}
                <span className="ml-auto text-[11px] text-[#B0BAD0] hidden sm:inline">Enter 추가 · Shift+Enter 줄바꿈</span>
                <button onClick={addMemo} disabled={!draft.trim()}
                  className="px-3 py-1 rounded-lg bg-[#1A3FAA] text-white text-xs font-semibold disabled:opacity-30 hover:bg-[#2B52CC] transition">
                  추가
                </button>
              </div>
            </div>

            {/* 이 페이지의 메모 */}
            <div className="flex-1 overflow-y-auto px-5 pb-6 space-y-2.5">
              {pageMemos.length === 0 ? (
                <div className="mt-6 text-center">
                  <p className="text-sm font-semibold text-[#5B6887]">이 페이지에는 아직 메모가 없어요</p>
                  <div className="mt-3 inline-grid grid-cols-2 gap-2 text-left">
                    {TAG_ORDER.map((k) => {
                      const I = TAGS[k].icon;
                      return (
                        <button key={k} onClick={() => { setDraftTag(k); composerRef.current?.focus(); }}
                          className="flex items-start gap-2 rounded-lg border border-[#E3E8F5] bg-white px-3 py-2 hover:border-[#A8B8E8] transition">
                          <I className="w-4 h-4 mt-0.5 text-[#5B6887]" />
                          <span>
                            <span className="block text-xs font-semibold text-[#0F1729]">{TAGS[k].label}</span>
                            <span className="block text-[11px] text-[#8B96B0]">{TAGS[k].hint}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                pageMemos.map((m) => (
                  <MemoCard key={m.id} memo={m} onChange={(patch) => updateMemo(m.id, patch)} onDelete={() => deleteMemo(m.id)} />
                ))
              )}
            </div>
          </section>
        </div>
      ) : (
        /* 모아보기 */
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="px-5 pt-4 pb-3 space-y-2.5 border-b border-[#E3E8F5] bg-white">
            <div className="flex items-center gap-1.5 flex-wrap">
              {([
                ["all", "전체", counts.all],
                ["open", "미해결 질문", counts.open],
                ["key", "핵심", counts.key],
                ["exam", "시험", counts.exam],
                ["question", "질문", counts.question],
                ["note", "필기", counts.note],
              ] as const).map(([k, label, n]) => (
                <button key={k} onClick={() => setReviewTag(k)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium border transition ${
                    reviewTag === k ? "bg-[#1A3FAA] text-white border-[#1A3FAA]" : "text-[#5B6887] border-[#D1D9F0] hover:bg-[#F0F4FF]"
                  }`}>
                  {label} <span className="opacity-70 tabular-nums">{n}</span>
                </button>
              ))}
              <button onClick={copyAll} disabled={memos.length === 0}
                className="ml-auto flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-[#5B6887] hover:bg-[#F0F4FF] disabled:opacity-30">
                <Copy className="w-3.5 h-3.5" /> 마크다운 복사
              </button>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#B0BAD0]" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="메모 검색"
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#D1D9F0] text-sm focus:outline-none focus:border-[#1A3FAA]" />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {reviewList.length === 0 ? (
              <p className="text-center text-sm text-[#8B96B0] mt-10">
                {memos.length === 0 ? "아직 메모가 없어요. 페이지별 탭에서 메모를 남겨보세요." : "조건에 맞는 메모가 없어요."}
              </p>
            ) : (
              reviewList.map((m, i) => {
                const newPage = i === 0 || reviewList[i - 1].page !== m.page;
                return (
                  <Fragment key={m.id}>
                    {newPage && (
                      <button onClick={() => goToPage(m.page, { jump: true })}
                        className={`flex items-center gap-2 text-left group ${i === 0 ? "" : "mt-5"} mb-2`}>
                        <span className="text-xs font-bold text-[#1A3FAA] tabular-nums">{m.page === 0 ? "전체" : `${m.page}페이지`}</span>
                        <span className="text-xs text-[#8B96B0] truncate group-hover:text-[#1A3FAA]">{m.page ? pageTitles?.[m.page] ?? "" : ""}</span>
                        <ChevronRight className="w-3 h-3 text-[#B0BAD0] group-hover:text-[#1A3FAA]" />
                      </button>
                    )}
                    <div className="mb-2">
                      <MemoCard memo={m} onChange={(patch) => updateMemo(m.id, patch)} onDelete={() => deleteMemo(m.id)} />
                    </div>
                  </Fragment>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
