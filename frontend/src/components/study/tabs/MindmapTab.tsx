"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import apiClient from "@/lib/api/client";
import { toast } from "sonner";
import { errorMessage, AI_TIMEOUT } from "@/lib/errorMessage";
import type { MindmapResponse, MindmapNode } from "@/types/study.types";
import { Loader2, Maximize2, ZoomIn, ZoomOut, X, Sparkles, SlidersHorizontal } from "lucide-react";

// ── Depth styles (light theme) ─────────────────────────────────────────────
const DEPTH_STYLES = [
  {
    node: "bg-[#1A3FAA] border-[#1A3FAA] text-white font-bold text-sm px-4 py-2 shadow-lg shadow-blue-200 cursor-default",
    line: "border-[#1A3FAA]/30",
    expand: "bg-white/20 hover:bg-white/30 text-white border-white/30",
  },
  {
    node: "bg-white border-[#1A3FAA] text-[#1A3FAA] font-semibold text-sm px-3 py-1.5 shadow-sm hover:shadow-md transition-shadow cursor-pointer",
    line: "border-[#1A3FAA]/25",
    expand: "bg-[#EEF2FF] hover:bg-[#D1D9F0] text-[#1A3FAA] border-[#A8B8E8]",
  },
  {
    node: "bg-[#EEF2FF] border-[#A8B8E8] text-[#3B4A6B] font-medium text-xs px-3 py-1.5 hover:border-[#1A3FAA] transition-colors cursor-pointer",
    line: "border-[#A8B8E8]/70",
    expand: "bg-white hover:bg-[#EEF2FF] text-[#5B6887] border-[#D1D9F0]",
  },
  {
    node: "bg-white border-[#D1D9F0] text-[#5B6887] text-xs px-2.5 py-1 hover:border-[#A8B8E8] transition-colors cursor-pointer",
    line: "border-[#C5CFEA]",
    expand: "bg-[#F0F4FF] hover:bg-[#EEF2FF] text-[#8B96B0] border-[#D1D9F0]",
  },
];

// ── Node component ─────────────────────────────────────────────────────────
function MindmapNodeView({ node, depth = 0 }: { node: MindmapNode; depth?: number }) {
  const [expanded, setExpanded] = useState(depth < 2);
  const [showTooltip, setShowTooltip] = useState(false);
  const hasChildren = (node.children?.length ?? 0) > 0;
  const isRoot = depth === 0;
  const s = DEPTH_STYLES[Math.min(depth, DEPTH_STYLES.length - 1)];

  return (
    <div className="flex items-center">
      {/* Node */}
      <div className="flex items-center gap-1 shrink-0">
        <div className="relative">
          <div
            className={`rounded-xl border whitespace-nowrap select-none ${s.node}`}
            style={{ maxWidth: 180 }}
            onMouseEnter={() => node.summary && setShowTooltip(true)}
            onMouseLeave={() => setShowTooltip(false)}
          >
            <span className="block truncate">{node.label}</span>
          </div>

          {/* Tooltip */}
          {showTooltip && node.summary && (
            <div className="absolute left-0 top-full mt-1.5 z-50 w-52 bg-white border border-[#D1D9F0] rounded-xl p-3 shadow-xl text-xs text-[#3B4A6B] leading-relaxed pointer-events-none">
              <div className="absolute -top-1.5 left-4 w-3 h-3 bg-white border-l border-t border-[#D1D9F0] rotate-45" />
              {node.summary}
            </div>
          )}
        </div>

        {/* Expand / collapse button */}
        {hasChildren && !isRoot && (
          <button
            onClick={() => setExpanded((e) => !e)}
            className={`w-5 h-5 rounded-md border text-[10px] flex items-center justify-center transition shrink-0 font-bold ${s.expand}`}
          >
            {expanded ? "−" : "+"}
          </button>
        )}
      </div>

      {/* Children — 각 자식이 자기 연결선(엘보)을 그려서 선이 첫/마지막 자식 중심에서 정확히 끝나게 한다 */}
      {hasChildren && (isRoot || expanded) && (
        <div className="relative flex flex-col pl-10 ml-1">
          {/* 부모 → 분기점 짧은 연결선 */}
          <div className={`absolute left-[-4px] top-1/2 w-6 border-t ${s.line}`} />
          {node.children!.map((child, i) => {
            const count = node.children!.length;
            const first = i === 0;
            const last = i === count - 1;
            return (
              <div key={i} className="relative flex items-center py-[5px]">
                {count === 1 ? (
                  <div className={`absolute left-[-20px] top-1/2 w-5 border-t ${s.line}`} />
                ) : first ? (
                  <div className={`absolute left-[-20px] top-1/2 bottom-0 w-5 border-l border-t rounded-tl-xl ${s.line}`} />
                ) : last ? (
                  <div className={`absolute left-[-20px] top-0 h-1/2 w-5 border-l border-b rounded-bl-xl ${s.line}`} />
                ) : (
                  <>
                    <div className={`absolute left-[-20px] top-0 bottom-0 border-l ${s.line}`} />
                    <div className={`absolute left-[-20px] top-1/2 w-5 border-t ${s.line}`} />
                  </>
                )}
                <MindmapNodeView node={child} depth={depth + 1} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Interactive canvas ─────────────────────────────────────────────────────
function MindmapCanvas({ data }: { data: MindmapResponse }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [transform, setTransform] = useState({ x: 40, y: 40, scale: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 });

  const handleWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const rect = containerRef.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setTransform((t) => {
      const newScale = Math.min(3, Math.max(0.2, t.scale * factor));
      const ratio = newScale / t.scale;
      return {
        x: mx - ratio * (mx - t.x),
        y: my - ratio * (my - t.y),
        scale: newScale,
      };
    });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [handleWheel]);

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, ox: transform.x, oy: transform.y };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!isPanning) return;
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;
    setTransform((t) => ({ ...t, x: panStart.current.ox + dx, y: panStart.current.oy + dy }));
  };

  const onMouseUp = () => setIsPanning(false);

  const fitToScreen = () => setTransform({ x: 40, y: 40, scale: 1 });
  const zoomIn = () => setTransform((t) => ({ ...t, scale: Math.min(3, +(t.scale * 1.2).toFixed(2)) }));
  const zoomOut = () => setTransform((t) => ({ ...t, scale: Math.max(0.2, +(t.scale * 0.8).toFixed(2)) }));

  return (
    <div className="relative flex-1 overflow-hidden bg-[#F8FAFF]" style={{ minHeight: 0 }}>
      {/* Grid background */}
      <div
        className="absolute inset-0 opacity-40"
        style={{
          backgroundImage: `radial-gradient(circle, #A8B8E8 1px, transparent 1px)`,
          backgroundSize: "28px 28px",
          backgroundPosition: `${transform.x % 28}px ${transform.y % 28}px`,
        }}
      />

      {/* Canvas */}
      <div
        ref={containerRef}
        className={`absolute inset-0 ${isPanning ? "cursor-grabbing" : "cursor-grab"}`}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
        onDoubleClick={fitToScreen}
      >
        <div
          style={{
            transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
            transformOrigin: "0 0",
            display: "inline-block",
            padding: "20px 60px 60px 20px",
          }}
        >
          <MindmapNodeView
            node={{ label: data.title, summary: data.summary, children: data.children }}
            depth={0}
          />
        </div>
      </div>

      {/* Controls */}
      <div className="absolute bottom-4 right-4 flex flex-col gap-1.5 z-10">
        <button
          onClick={fitToScreen}
          title="화면에 맞추기 (더블클릭)"
          className="w-8 h-8 flex items-center justify-center bg-white border border-[#D1D9F0] rounded-lg shadow-sm hover:bg-[#EEF2FF] text-[#1A3FAA] transition"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={zoomIn}
          title="확대"
          className="w-8 h-8 flex items-center justify-center bg-white border border-[#D1D9F0] rounded-lg shadow-sm hover:bg-[#EEF2FF] text-[#1A3FAA] transition"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={zoomOut}
          title="축소"
          className="w-8 h-8 flex items-center justify-center bg-white border border-[#D1D9F0] rounded-lg shadow-sm hover:bg-[#EEF2FF] text-[#1A3FAA] transition"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Zoom indicator */}
      <div className="absolute bottom-4 left-4 z-10 bg-white/80 border border-[#D1D9F0] rounded-lg px-2 py-1 text-xs text-[#5B6887] font-medium backdrop-blur-sm">
        {Math.round(transform.scale * 100)}%
      </div>
    </div>
  );
}

// ── 생성 옵션 폼 ───────────────────────────────────────────────────────────
type Detail = "brief" | "normal" | "detailed";
type Lang = "ko" | "en";
interface MindmapOptions {
  instructions: string;
  detail: Detail;
  language: Lang;
}
const DEFAULT_OPTIONS: MindmapOptions = { instructions: "", detail: "normal", language: "ko" };

const PROMPT_EXAMPLES = [
  "시험 범위인 3장 내용만 마인드맵으로 만들어 줘",
  "핵심 개념 간의 비교·차이가 잘 드러나게 해 줘",
  "알고리즘 단계별 흐름 위주로 정리해 줘",
];

function MindmapOptionsForm({
  initial, generating, onSubmit, onCancel,
}: {
  initial: MindmapOptions;
  generating: boolean;
  onSubmit: (o: MindmapOptions) => void;
  onCancel?: () => void;
}) {
  const [o, setO] = useState<MindmapOptions>(initial);
  const seg = (on: boolean) =>
    `flex-1 px-3 py-1.5 rounded-md text-sm font-medium transition ${on ? "bg-white text-[#1A3FAA] shadow-sm" : "text-[#5B6887] hover:text-[#1A3FAA]"}`;

  return (
    <div className="w-full max-w-xl bg-white rounded-2xl border border-[#D1D9F0] shadow-xl shadow-[#1A3FAA]/5 p-6">
      <div className="flex items-center justify-between mb-5">
        <h3 className="flex items-center gap-2 text-lg font-bold text-[#0F1729]">
          <Sparkles className="w-5 h-5 text-[#1A3FAA]" /> 마인드맵 만들기
        </h3>
        {onCancel && (
          <button onClick={onCancel} aria-label="닫기" className="p-1.5 rounded-lg text-[#8B96B0] hover:bg-[#F0F4FF]">
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 mb-5">
        <div>
          <p className="text-sm font-semibold text-[#3B4A6B] mb-1.5">자세한 정도</p>
          <div className="flex rounded-lg bg-[#F0F4FF] p-0.5">
            {([["brief", "간단히"], ["normal", "보통"], ["detailed", "자세히"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setO({ ...o, detail: k })} className={seg(o.detail === k)}>{l}</button>
            ))}
          </div>
        </div>
        <div>
          <p className="text-sm font-semibold text-[#3B4A6B] mb-1.5">언어</p>
          <div className="flex rounded-lg bg-[#F0F4FF] p-0.5">
            {([["ko", "한국어"], ["en", "English"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setO({ ...o, language: k })} className={seg(o.language === k)}>{l}</button>
            ))}
          </div>
        </div>
      </div>

      <p className="text-sm font-semibold text-[#3B4A6B] mb-1.5">
        어떤 마인드맵을 원하세요? <span className="font-normal text-[#8B96B0]">(선택)</span>
      </p>
      <textarea
        value={o.instructions}
        onChange={(e) => setO({ ...o, instructions: e.target.value.slice(0, 500) })}
        rows={4}
        placeholder={"비워두면 강의자료 전체로 만들어요. 예를 들면:\n" + PROMPT_EXAMPLES.map((e) => "• " + e).join("\n")}
        className="w-full resize-none rounded-xl border border-[#D1D9F0] px-4 py-3 text-[15px] text-[#1A2050] placeholder-[#B0BAD0] leading-relaxed focus:outline-none focus:border-[#1A3FAA] focus:ring-2 focus:ring-[#1A3FAA]/10"
      />
      <div className="flex flex-wrap gap-1.5 mt-2">
        {PROMPT_EXAMPLES.map((ex) => (
          <button key={ex} onClick={() => setO({ ...o, instructions: ex })}
            className="px-2.5 py-1 rounded-full border border-[#D1D9F0] text-xs text-[#5B6887] hover:border-[#A8B8E8] hover:text-[#1A3FAA] hover:bg-[#EEF2FF] transition">
            {ex}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between mt-6">
        <span className="text-xs text-[#B0BAD0] tabular-nums">{o.instructions.length}/500</span>
        <div className="flex items-center gap-2">
          {onCancel && (
            <button onClick={onCancel} className="px-4 py-2 rounded-xl text-sm font-semibold text-[#5B6887] hover:bg-[#F0F4FF]">취소</button>
          )}
          <button
            onClick={() => onSubmit(o)}
            disabled={generating}
            className="flex items-center gap-2 px-5 py-2 rounded-xl bg-[#1A3FAA] hover:bg-[#2B52CC] disabled:opacity-60 text-white text-sm font-semibold shadow-md shadow-blue-200 transition"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            지금 생성
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main tab ───────────────────────────────────────────────────────────────
export default function MindmapTab({ documentId }: { documentId: string }) {
  const [data, setData] = useState<(MindmapResponse & { options?: MindmapOptions }) | null>(null);
  const [generating, setGenerating] = useState(false);
  const [checked, setChecked] = useState(false);
  const [showForm, setShowForm] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient.get(`/api/ai/${documentId}/mindmap`);
        if (res.data) setData(res.data);
      } catch { /* 404 = not yet generated */ }
      setChecked(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function generate(options: MindmapOptions) {
    setGenerating(true);
    setShowForm(false);
    try {
      const res = await apiClient.post(
        `/api/ai/${documentId}/mindmap`,
        { force: true, ...options },
        { timeout: AI_TIMEOUT }
      );
      setData(res.data);
    } catch (e) {
      toast.error(errorMessage(e, "마인드맵 생성에 실패했습니다. 잠시 후 다시 시도해주세요."));
    } finally {
      setGenerating(false);
    }
  }

  if (!checked) {
    return (
      <div className="flex items-center justify-center h-40">
        <Loader2 className="w-5 h-5 animate-spin text-[#8B96B0]" />
      </div>
    );
  }

  if (generating && !data) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4">
        <img src="/chacha.webp" alt="차차" className="w-16 h-16 object-contain animate-pulse" />
        <p className="text-[#5B6887] text-base font-medium">개념 구조를 분석 중입니다... (1분 내외)</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="h-full overflow-y-auto flex items-start justify-center px-5 py-10 bg-[#F8FAFF]">
        <MindmapOptionsForm initial={DEFAULT_OPTIONS} generating={generating} onSubmit={generate} />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full relative">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[#D1D9F0] bg-white shrink-0">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-[#0F1729]">마인드맵</h2>
          {data.options?.instructions ? (
            <p className="text-xs text-[#5B6887] mt-0.5 truncate">요청: {data.options.instructions}</p>
          ) : data.summary ? (
            <p className="text-xs text-[#5B6887] mt-0.5 truncate">{data.summary}</p>
          ) : null}
        </div>
        <button
          onClick={() => setShowForm(true)}
          disabled={generating}
          className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-[#5B6887] border border-[#D1D9F0] hover:text-[#1A3FAA] hover:border-[#A8B8E8] hover:bg-[#EEF2FF] disabled:opacity-40 transition font-medium"
        >
          {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <SlidersHorizontal className="w-4 h-4" />}
          {generating ? "생성 중..." : "다시 만들기"}
        </button>
      </div>

      <MindmapCanvas data={data} />

      {showForm && (
        <div className="absolute inset-0 z-40 bg-[#0F1729]/30 backdrop-blur-[2px] flex items-start justify-center px-5 py-10 overflow-y-auto"
          onClick={(e) => { if (e.target === e.currentTarget) setShowForm(false); }}>
          <MindmapOptionsForm
            initial={data.options ?? DEFAULT_OPTIONS}
            generating={generating}
            onSubmit={generate}
            onCancel={() => setShowForm(false)}
          />
        </div>
      )}
    </div>
  );
}
