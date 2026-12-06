"use client";

/**
 * 구조화 메모 — 마크다운 기반.
 * - 툴바: 제목/소제목/굵게/목록/체크리스트/번호/중요(인용)/구분선
 * - 템플릿: 코넬 노트, 개념 정리, 질문 노트, 시험 대비
 * - 목차(개요): 제목을 클릭하면 해당 위치로 이동
 * - 보기 모드: 체크박스를 클릭해 바로 완료 처리
 * 저장 형식은 기존과 같은 plain text(markdown)이라 DB 변경 없음.
 */

import { useState, useEffect, useRef, useMemo, useCallback, Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Save, Loader2, Check, Heading2, Heading3, Bold, List, ListOrdered, ListChecks,
  Quote, Minus, LayoutTemplate, Eye, Pencil, ListTree, AlertCircle,
} from "lucide-react";
import { documentsApi } from "@/lib/api/documents.api";

// ── 템플릿 ──────────────────────────────────────────────────────────────────
const TEMPLATES: { name: string; desc: string; body: string }[] = [
  {
    name: "코넬 노트",
    desc: "키워드 · 필기 · 요약",
    body: `## 키워드 / 질문
-

## 필기
-

## 요약
> 이 강의를 한 문장으로:
`,
  },
  {
    name: "개념 정리",
    desc: "정의 · 특징 · 예시",
    body: `## 개념:
- **정의**:
- **특징**:
- **예시**:
- **헷갈리는 점**:
`,
  },
  {
    name: "질문 노트",
    desc: "모르는 것 체크리스트",
    body: `## 이해 안 된 부분
- [ ]
- [ ]

## 교수님/튜터에게 물어볼 것
- [ ]
`,
  },
  {
    name: "시험 대비",
    desc: "출제 포인트 · 암기 · 복습",
    body: `## 시험 포인트
> 교수님이 강조한 부분:

## 꼭 외울 것
1.
2.

## 복습 체크
- [ ] 1회독
- [ ] 퀴즈 풀기
- [ ] 오답 정리
`,
  },
];

// ── 툴바 정의 ───────────────────────────────────────────────────────────────
type ToolId = "h2" | "h3" | "bold" | "ul" | "ol" | "check" | "quote" | "hr";
const TOOLS: { id: ToolId; icon: React.ReactNode; label: string }[] = [
  { id: "h2", icon: <Heading2 className="w-4 h-4" />, label: "제목" },
  { id: "h3", icon: <Heading3 className="w-4 h-4" />, label: "소제목" },
  { id: "bold", icon: <Bold className="w-4 h-4" />, label: "굵게 (⌘B)" },
  { id: "ul", icon: <List className="w-4 h-4" />, label: "글머리 목록" },
  { id: "ol", icon: <ListOrdered className="w-4 h-4" />, label: "번호 목록" },
  { id: "check", icon: <ListChecks className="w-4 h-4" />, label: "체크리스트" },
  { id: "quote", icon: <Quote className="w-4 h-4" />, label: "중요 표시" },
  { id: "hr", icon: <Minus className="w-4 h-4" />, label: "구분선" },
];

// ── 인라인 렌더링 (**굵게**, `코드`) ────────────────────────────────────────
function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (p.startsWith("**") && p.endsWith("**") && p.length > 4)
          return <strong key={i} className="font-semibold text-[#0F1729]">{p.slice(2, -2)}</strong>;
        if (p.startsWith("`") && p.endsWith("`") && p.length > 2)
          return <code key={i} className="px-1 py-0.5 rounded bg-[#EEF2FF] text-[#1A3FAA] text-[0.9em]">{p.slice(1, -1)}</code>;
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

// ── 보기 모드 렌더러 ────────────────────────────────────────────────────────
function NotePreview({
  content,
  onToggleCheck,
  headingRefs,
}: {
  content: string;
  onToggleCheck: (lineIndex: number) => void;
  headingRefs: React.MutableRefObject<Record<number, HTMLElement | null>>;
}) {
  const lines = content.split("\n");
  if (!content.trim()) {
    return <p className="text-[#B0BAD0]">아직 작성한 메모가 없습니다. 편집 모드에서 작성해보세요.</p>;
  }

  return (
    <div className="space-y-1.5">
      {lines.map((raw, i) => {
        const indent = (raw.match(/^\s*/)?.[0].length ?? 0) >= 2 ? "ml-6" : "";
        const line = raw.trim();
        const setRef = (el: HTMLElement | null) => { headingRefs.current[i] = el; };

        if (!line) return <div key={i} className="h-2" />;
        if (/^#\s/.test(line))
          return <h1 key={i} ref={setRef} className="text-xl font-bold text-[#0F1729] pt-3 pb-1">{<Inline text={line.slice(2)} />}</h1>;
        if (/^##\s/.test(line))
          return (
            <h2 key={i} ref={setRef} className="text-lg font-bold text-[#1A3FAA] pt-4 pb-1 border-b border-[#D1D9F0]">
              <Inline text={line.slice(3)} />
            </h2>
          );
        if (/^###\s/.test(line))
          return <h3 key={i} ref={setRef} className="text-base font-semibold text-[#0F1729] pt-2"><Inline text={line.slice(4)} /></h3>;
        if (/^(-{3,}|\*{3,})$/.test(line)) return <hr key={i} className="my-3 border-[#D1D9F0]" />;

        const check = line.match(/^[-*]\s\[( |x|X)\]\s?(.*)$/);
        if (check) {
          const done = check[1].toLowerCase() === "x";
          return (
            <label key={i} className={`flex items-start gap-2 cursor-pointer ${indent}`}>
              <input
                type="checkbox"
                checked={done}
                onChange={() => onToggleCheck(i)}
                className="mt-1 w-4 h-4 accent-[#1A3FAA] shrink-0"
              />
              <span className={done ? "line-through text-[#8B96B0]" : "text-[#1A2050]"}>
                <Inline text={check[2]} />
              </span>
            </label>
          );
        }
        if (/^[-*•]\s/.test(line))
          return (
            <div key={i} className={`flex gap-2 ${indent}`}>
              <span className="mt-2 shrink-0 w-1.5 h-1.5 rounded-full bg-[#1A3FAA]/60" />
              <span className="text-[#1A2050]"><Inline text={line.slice(2)} /></span>
            </div>
          );
        const num = line.match(/^(\d+)\.\s(.*)$/);
        if (num)
          return (
            <div key={i} className={`flex gap-2 ${indent}`}>
              <span className="shrink-0 font-semibold text-[#1A3FAA] min-w-[1.2rem]">{num[1]}.</span>
              <span className="text-[#1A2050]"><Inline text={num[2]} /></span>
            </div>
          );
        if (line.startsWith(">"))
          return (
            <div key={i} className="flex gap-2 px-3 py-2 rounded-lg bg-amber-50 border-l-4 border-amber-400 text-[#3B4A6B]">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-500" />
              <span><Inline text={line.replace(/^>\s?/, "")} /></span>
            </div>
          );
        return <p key={i} className="text-[#1A2050]"><Inline text={line} /></p>;
      })}
    </div>
  );
}

// ── 메인 ────────────────────────────────────────────────────────────────────
type SaveState = "idle" | "saving" | "saved" | "error";

export default function NotesTab({ documentId }: { documentId: string }) {
  const [content, setContent] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [mode, setMode] = useState<"edit" | "view">("edit");
  const [showOutline, setShowOutline] = useState(true);
  const [showTemplates, setShowTemplates] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const headingRefs = useRef<Record<number, HTMLElement | null>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["notes", documentId],
    queryFn: () => documentsApi.getNotes(documentId),
    // 작성 중 창 포커스로 재조회되면 입력 중인 내용을 덮어쓸 수 있으므로 끈다
    refetchOnWindowFocus: false,
  });

  // 서버 데이터가 처음 도착하면 편집 상태로 옮긴다 (render 중 상태 조정 패턴)
  const [loadedFrom, setLoadedFrom] = useState<typeof data>(undefined);
  if (data && data !== loadedFrom) {
    setLoadedFrom(data);
    if (loadedFrom === undefined) setContent(data.content);
  }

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

  // 탭 이동/페이지 이탈 시 저장되지 않은 내용 즉시 저장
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

  function update(val: string) {
    setContent(val);
    setSaveState("idle");
    pending.current = val;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(val), 1200);
  }

  // ── 편집 도우미 ──────────────────────────────────────────────────────────
  /** 선택한 줄들 앞에 접두사를 붙이거나(이미 있으면 제거) */
  function toggleLinePrefix(prefix: string, pattern: RegExp) {
    const ta = textareaRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const lineStart = content.lastIndexOf("\n", s - 1) + 1;
    const nl = content.indexOf("\n", e);
    const lineEnd = nl === -1 ? content.length : nl;
    const block = content.slice(lineStart, lineEnd).split("\n");
    const allHave = block.every((l) => pattern.test(l));
    const next = block
      .map((l, idx) => {
        const stripped = l.replace(/^(#{1,3}\s|[-*]\s\[[ xX]\]\s|[-*•]\s|\d+\.\s|>\s?)/, "");
        if (allHave) return stripped;
        const p = prefix === "1. " ? `${idx + 1}. ` : prefix;
        return p + stripped;
      })
      .join("\n");
    const val = content.slice(0, lineStart) + next + content.slice(lineEnd);
    update(val);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(lineStart, lineStart + next.length);
    });
  }

  function wrapSelection(mark: string) {
    const ta = textareaRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const sel = content.slice(s, e) || "강조할 내용";
    const val = content.slice(0, s) + mark + sel + mark + content.slice(e);
    update(val);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(s + mark.length, s + mark.length + sel.length);
    });
  }

  function insertBlock(text: string) {
    const ta = textareaRef.current;
    const pos = ta ? ta.selectionStart : content.length;
    const before = content.slice(0, pos);
    const sep = before && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "";
    const val = before + sep + text + content.slice(pos);
    update(val);
    const caret = (before + sep + text).length;
    setMode("edit");
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(caret, caret);
    });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const ta = e.currentTarget;
    const mod = e.metaKey || e.ctrlKey;

    if (mod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      wrapSelection("**");
      return;
    }

    // Tab / Shift+Tab: 목록 들여쓰기
    if (e.key === "Tab") {
      e.preventDefault();
      const s = ta.selectionStart;
      const lineStart = content.lastIndexOf("\n", s - 1) + 1;
      if (e.shiftKey) {
        if (content.startsWith("  ", lineStart)) {
          update(content.slice(0, lineStart) + content.slice(lineStart + 2));
          requestAnimationFrame(() => ta.setSelectionRange(Math.max(lineStart, s - 2), Math.max(lineStart, s - 2)));
        }
      } else {
        update(content.slice(0, lineStart) + "  " + content.slice(lineStart));
        requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2));
      }
      return;
    }

    // Enter: 목록/체크리스트/번호 자동 이어쓰기
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      const s = ta.selectionStart;
      if (s !== ta.selectionEnd) return;
      const lineStart = content.lastIndexOf("\n", s - 1) + 1;
      const line = content.slice(lineStart, s);
      const m = line.match(/^(\s*)([-*]\s\[[ xX]\]\s|[-*•]\s|(\d+)\.\s)(.*)$/);
      if (!m) return;
      e.preventDefault();
      const [, ws, marker, n, rest] = m;
      if (!rest.trim()) {
        // 빈 항목에서 Enter → 목록 종료
        update(content.slice(0, lineStart) + content.slice(s));
        requestAnimationFrame(() => ta.setSelectionRange(lineStart, lineStart));
        return;
      }
      const nextMarker = n ? `${Number(n) + 1}. ` : marker.includes("[") ? "- [ ] " : marker;
      const ins = "\n" + ws + nextMarker;
      update(content.slice(0, s) + ins + content.slice(s));
      requestAnimationFrame(() => ta.setSelectionRange(s + ins.length, s + ins.length));
    }
  }

  function runTool(id: ToolId) {
    switch (id) {
      case "h2": return toggleLinePrefix("## ", /^##\s/);
      case "h3": return toggleLinePrefix("### ", /^###\s/);
      case "bold": return wrapSelection("**");
      case "ul": return toggleLinePrefix("- ", /^[-*•]\s(?!\[)/);
      case "ol": return toggleLinePrefix("1. ", /^\d+\.\s/);
      case "check": return toggleLinePrefix("- [ ] ", /^[-*]\s\[[ xX]\]/);
      case "quote": return toggleLinePrefix("> ", /^>/);
      case "hr": return insertBlock("---\n");
    }
  }

  function toggleCheck(lineIndex: number) {
    const lines = content.split("\n");
    const l = lines[lineIndex];
    lines[lineIndex] = /\[[xX]\]/.test(l) ? l.replace(/\[[xX]\]/, "[ ]") : l.replace("[ ]", "[x]");
    update(lines.join("\n"));
  }

  // ── 목차 / 통계 ─────────────────────────────────────────────────────────
  const outline = useMemo(() => {
    const items: { level: number; text: string; line: number; offset: number }[] = [];
    let offset = 0;
    content.split("\n").forEach((l, i) => {
      const m = l.match(/^(#{1,3})\s+(.+)/);
      if (m) items.push({ level: m[1].length, text: m[2].replace(/\*\*/g, ""), line: i, offset });
      offset += l.length + 1;
    });
    return items;
  }, [content]);

  const tasks = useMemo(() => {
    const all = content.match(/^\s*[-*]\s\[[ xX]\]/gm) ?? [];
    const done = all.filter((t) => /\[[xX]\]/.test(t)).length;
    return { total: all.length, done };
  }, [content]);

  function jumpTo(item: { line: number; offset: number }) {
    if (mode === "view") {
      headingRefs.current[item.line]?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(item.offset, item.offset);
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 26;
    ta.scrollTop = Math.max(0, item.line * lineHeight - 40);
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

  const toolBtn =
    "p-1.5 rounded-md text-[#5B6887] hover:bg-[#EEF2FF] hover:text-[#1A3FAA] transition disabled:opacity-40";

  return (
    <div className="flex flex-col h-full">
      {/* 헤더 */}
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D1D9F0] bg-white shrink-0">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-bold text-[#0F1729]">메모</h2>
          <div className="flex rounded-lg border border-[#D1D9F0] overflow-hidden text-sm">
            <button
              onClick={() => setMode("edit")}
              className={`flex items-center gap-1 px-2.5 py-1 transition ${mode === "edit" ? "bg-[#1A3FAA] text-white" : "text-[#5B6887] hover:bg-[#EEF2FF]"}`}
            >
              <Pencil className="w-3.5 h-3.5" /> 편집
            </button>
            <button
              onClick={() => setMode("view")}
              className={`flex items-center gap-1 px-2.5 py-1 transition ${mode === "view" ? "bg-[#1A3FAA] text-white" : "text-[#5B6887] hover:bg-[#EEF2FF]"}`}
            >
              <Eye className="w-3.5 h-3.5" /> 보기
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1.5 text-sm text-[#8B96B0] font-medium">
          {saveState === "saving" ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> 저장 중</>
          ) : saveState === "saved" ? (
            <><Check className="w-4 h-4 text-green-500" /> 저장됨</>
          ) : saveState === "error" ? (
            <button
              onClick={() => { save(content); toast.info("다시 저장하는 중입니다."); }}
              className="flex items-center gap-1 text-red-500 hover:underline"
            >
              <AlertCircle className="w-4 h-4" /> 저장 실패 · 재시도
            </button>
          ) : (
            <><Save className="w-4 h-4" /> 자동 저장</>
          )}
        </div>
      </div>

      {/* 툴바 */}
      <div className="flex items-center gap-0.5 px-3 py-1.5 border-b border-[#D1D9F0] bg-[#FAFBFF] shrink-0 flex-wrap relative">
        {TOOLS.map((t) => (
          <button key={t.id} title={t.label} aria-label={t.label} onClick={() => runTool(t.id)} disabled={mode !== "edit"} className={toolBtn}>
            {t.icon}
          </button>
        ))}
        <div className="w-px h-5 bg-[#D1D9F0] mx-1" />
        <button
          onClick={() => setShowTemplates((v) => !v)}
          className="flex items-center gap-1 px-2 py-1 rounded-md text-sm text-[#5B6887] hover:bg-[#EEF2FF] hover:text-[#1A3FAA] transition"
        >
          <LayoutTemplate className="w-4 h-4" /> 템플릿
        </button>
        <button
          onClick={() => setShowOutline((v) => !v)}
          className={`flex items-center gap-1 px-2 py-1 rounded-md text-sm transition ${showOutline ? "text-[#1A3FAA] bg-[#EEF2FF]" : "text-[#5B6887] hover:bg-[#EEF2FF]"}`}
        >
          <ListTree className="w-4 h-4" /> 목차
        </button>
        {tasks.total > 0 && (
          <span className="ml-auto text-xs text-[#8B96B0] font-medium">
            체크 {tasks.done}/{tasks.total}
          </span>
        )}

        {showTemplates && (
          <div className="absolute left-3 top-full mt-1 z-30 w-64 bg-white border border-[#D1D9F0] rounded-xl shadow-xl p-1.5">
            {TEMPLATES.map((t) => (
              <button
                key={t.name}
                onClick={() => { insertBlock(t.body); setShowTemplates(false); }}
                className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#EEF2FF] transition"
              >
                <p className="text-sm font-semibold text-[#0F1729]">{t.name}</p>
                <p className="text-xs text-[#8B96B0]">{t.desc}</p>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 본문 */}
      <div className="flex-1 flex overflow-hidden bg-white" onClick={() => showTemplates && setShowTemplates(false)}>
        {showOutline && (
          <aside className="w-44 shrink-0 border-r border-[#D1D9F0] bg-[#FAFBFF] overflow-y-auto py-3 px-2 hidden sm:block">
            <p className="px-2 pb-2 text-xs font-semibold text-[#8B96B0]">목차</p>
            {outline.length === 0 ? (
              <p className="px-2 text-xs text-[#B0BAD0] leading-relaxed">
                <b>## 제목</b>을 추가하면 여기에 목차가 생겨요.
              </p>
            ) : (
              outline.map((o) => (
                <button
                  key={o.line}
                  onClick={() => jumpTo(o)}
                  className={`block w-full text-left truncate rounded-md py-1 text-sm hover:bg-[#EEF2FF] hover:text-[#1A3FAA] transition ${
                    o.level === 1 ? "px-2 font-semibold text-[#0F1729]" : o.level === 2 ? "px-2 text-[#3B4A6B]" : "pl-5 pr-2 text-xs text-[#5B6887]"
                  }`}
                  title={o.text}
                >
                  {o.text}
                </button>
              ))
            )}
          </aside>
        )}

        <div className="flex-1 overflow-hidden">
          {mode === "edit" ? (
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => update(e.target.value)}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              placeholder={`강의를 들으며 메모를 작성하세요.\n\n## 제목      → 목차에 표시\n- 목록       → Enter로 이어쓰기, Tab으로 들여쓰기\n- [ ] 할 일  → 보기 모드에서 체크\n> 중요한 내용\n\n상단 '템플릿'으로 코넬 노트 등을 바로 시작할 수 있어요. 자동 저장됩니다.`}
              className="w-full h-full resize-none bg-transparent text-base text-[#1A2050] placeholder-[#B0BAD0] p-5 focus:outline-none leading-relaxed font-[inherit]"
            />
          ) : (
            <div className="h-full overflow-y-auto p-5 text-base leading-relaxed">
              <NotePreview content={content} onToggleCheck={toggleCheck} headingRefs={headingRefs} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
