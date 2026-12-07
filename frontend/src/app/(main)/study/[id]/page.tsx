"use client";

import { use, useState, useEffect, useRef, useCallback } from "react";
import { isAxiosError } from "axios";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2, FileText, Upload } from "lucide-react";
import Link from "next/link";
import { documentsApi } from "@/lib/api/documents.api";

import SummaryTab from "@/components/study/tabs/SummaryTab";
import ExamPointsTab from "@/components/study/tabs/ExamPointsTab";
import MindmapTab from "@/components/study/tabs/MindmapTab";
import QuizTab from "@/components/study/tabs/QuizTab";
import FlashcardsTab from "@/components/study/tabs/FlashcardsTab";
import NotesTab from "@/components/study/tabs/NotesTab";
import TutorTab from "@/components/study/tabs/TutorTab";

const TABS = [
  { key: "summary",     label: "요약" },
  { key: "exam-points", label: "시험 포인트" },
  { key: "mindmap",     label: "마인드맵" },
  { key: "quiz",        label: "퀴즈" },
  { key: "flashcards",  label: "플래시카드" },
  { key: "notes",       label: "메모" },
  { key: "tutor",       label: "AI Tutor" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

// PDF ↔ 스튜디오 패널 너비 (%). 드래그로 조절하고 브라우저에 기억한다.
const SPLIT_KEY = "chacha_split_pct";
const SPLIT_DEFAULT = 45;
const SPLIT_MIN = 25;
const SPLIT_MAX = 75;
const clampSplit = (v: number) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v));

export default function StudyWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [activeTab, setActiveTab] = useState<TabKey>("summary");
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfFetchError, setPdfFetchError] = useState(false);
  // 보존 기간이 지나 원본이 지워진 문서(file-url 410) → "원본 다시 올리기"
  const [pdfExpired, setPdfExpired] = useState(false);
  const [reattachPct, setReattachPct] = useState<number | null>(null);
  const [reattachError, setReattachError] = useState<string | null>(null);
  const reattachInputRef = useRef<HTMLInputElement>(null);
  // 메모 탭에서 고른 페이지로 PDF 뷰어 이동 (#page=N). key로 다시 마운트해 확실히 이동시킨다.
  const [pdfJump, setPdfJump] = useState<{ page: number; n: number } | null>(null);
  const jumpPdfTo = (page: number) => setPdfJump((prev) => ({ page, n: (prev?.n ?? 0) + 1 }));
  const [isIOS] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return (
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
    );
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const [splitPct, setSplitPct] = useState<number>(() => {
    if (typeof window === "undefined") return SPLIT_DEFAULT;
    const saved = Number(localStorage.getItem(SPLIT_KEY));
    return saved ? clampSplit(saved) : SPLIT_DEFAULT;
  });
  const [dragging, setDragging] = useState(false);

  const saveSplit = (v: number) => {
    try { localStorage.setItem(SPLIT_KEY, String(Math.round(v * 10) / 10)); } catch { /* ignore */ }
  };
  const pctFromClientX = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return splitPct;
    return clampSplit(((clientX - rect.left) / rect.width) * 100);
  };
  const onDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging) setSplitPct(pctFromClientX(e.clientX));
  };
  const onDividerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    const v = pctFromClientX(e.clientX);
    setSplitPct(v);
    saveSplit(v);
  };
  const onDividerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    let v: number | null = null;
    if (e.key === "ArrowLeft") v = clampSplit(splitPct - step);
    else if (e.key === "ArrowRight") v = clampSplit(splitPct + step);
    else if (e.key === "Home") v = SPLIT_MIN;
    else if (e.key === "End") v = SPLIT_MAX;
    if (v === null) return;
    e.preventDefault();
    setSplitPct(v);
    saveSplit(v);
  };
  const resetSplit = () => {
    setSplitPct(SPLIT_DEFAULT);
    saveSplit(SPLIT_DEFAULT);
  };

  const { data: doc, isLoading } = useQuery({
    queryKey: ["document", id],
    queryFn: () => documentsApi.getDocument(id),
  });

  const pdfLoading = doc?.fileType === "PDF" && pdfUrl === null && !pdfFetchError;

  const loadPdfUrl = useCallback(() => {
    documentsApi.getFileUrl(id)
      .then((url) => {
        setPdfUrl(url);
        setPdfExpired(false);
        setPdfFetchError(false);
      })
      .catch((err) => {
        if (isAxiosError(err) && err.response?.status === 410) setPdfExpired(true);
        setPdfFetchError(true);
      });
  }, [id]);

  useEffect(() => {
    if (doc?.fileType === "PDF") loadPdfUrl();
  }, [doc, loadPdfUrl]);

  const handleReattach = async (file: File) => {
    setReattachError(null);
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setReattachError("PDF 파일을 골라주세요.");
      return;
    }
    setReattachPct(0);
    try {
      await documentsApi.reattachFile(id, file, setReattachPct);
      loadPdfUrl();
    } catch (err) {
      const msg = isAxiosError(err) && typeof err.response?.data === "string" ? err.response.data : null;
      setReattachError(msg || "원본을 올리지 못했습니다. 다시 시도해주세요.");
    } finally {
      setReattachPct(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full text-[#8B96B0]">
        <Loader2 className="w-7 h-7 animate-spin" />
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4">
        <img src="/chacha.webp" alt="차차" className="w-16 h-16 object-contain opacity-40" />
        <p className="text-[#8B96B0] text-base">문서를 찾을 수 없습니다.</p>
        <Link href="/study" className="text-[#1A3FAA] text-base font-semibold hover:underline">목록으로</Link>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`flex h-screen overflow-hidden bg-[#F0F4FF] ${dragging ? "select-none cursor-col-resize" : ""}`}
    >
      {/* 드래그 중에는 PDF iframe이 마우스 이벤트를 가로채지 않게 전체를 덮는다 */}
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}

      {/* ── Left: PDF Viewer ──────────────────────────────────── */}
      <div style={{ width: `${splitPct}%` }} className="shrink-0 min-w-0 flex flex-col bg-white">
        {/* PDF header */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[#D1D9F0] shrink-0 bg-white">
          <Link href="/study" className="text-[#8B96B0] hover:text-[#1A3FAA] transition">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="flex-1 min-w-0">
            <p className="text-base font-semibold text-[#0F1729] truncate">{doc.originalFileName}</p>
            <p className="text-sm text-[#8B96B0]">{doc.pageCount}페이지</p>
          </div>
          {/* Embedding status badge hidden (AI Tutor disabled)
          <span className={`text-sm px-2.5 py-0.5 rounded-md font-medium ${
            doc.embeddingStatus === "done"
              ? "bg-green-100 text-green-600 border border-green-200"
              : doc.embeddingStatus === "processing"
              ? "bg-yellow-100 text-yellow-600 border border-yellow-200"
              : "bg-[#EEF2FF] text-[#8B96B0]"
          }`}>
            {doc.embeddingStatus === "done" ? "인덱싱 완료"
              : doc.embeddingStatus === "processing" ? "인덱싱 중..."
              : doc.embeddingStatus === "failed" ? "인덱싱 실패"
              : "대기 중"}
          </span>
          */}
        </div>

        {/* PDF content */}
        <div className="flex-1 overflow-hidden">
          {doc.fileType !== "PDF" ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-6 gap-4">
              <img src="/chacha.webp" alt="차차" className="w-20 h-20 object-contain opacity-30" />
              <p className="text-[#5B6887] text-base">PPT/PPTX 파일은 미리보기를 지원하지 않습니다.</p>
              <p className="text-[#8B96B0] text-sm">오른쪽 탭에서 AI 학습 기능을 이용하세요.</p>
            </div>
          ) : pdfLoading ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="w-6 h-6 animate-spin text-[#1A3FAA]" />
            </div>
          ) : pdfUrl ? (
            isIOS ? (
              <div className="flex flex-col items-center justify-center h-full gap-5 px-6 text-center">
                <img src="/chacha.webp" alt="차차" className="w-16 h-16 object-contain opacity-50" />
                <p className="text-[#5B6887] text-base">iPad Safari에서는 PDF 미리보기를 지원하지 않습니다.</p>
                <a
                  href={pdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-5 py-3 rounded-xl bg-[#1A3FAA] text-white text-base font-semibold hover:bg-[#2B52CC] transition shadow-md shadow-blue-200"
                >
                  <FileText className="w-4 h-4" />
                  PDF 새 탭에서 열기
                </a>
              </div>
            ) : (
              <iframe
                key={pdfJump?.n ?? 0}
                src={pdfJump ? `${pdfUrl}#page=${pdfJump.page}` : pdfUrl}
                className="w-full h-full"
                title={doc.originalFileName}
              />
            )
          ) : pdfExpired ? (
            <div className="flex flex-col items-center justify-center h-full gap-4 px-6 text-center">
              <img src="/chacha.webp" alt="차차" className="w-16 h-16 object-contain opacity-40" />
              <div className="space-y-1">
                <p className="text-[#5B6887] text-base font-semibold">원본 PDF가 보존 기간이 지나 삭제됐어요</p>
                <p className="text-[#8B96B0] text-sm">
                  같은 파일을 다시 올리면 미리보기가 돌아와요. 요약·퀴즈·메모는 그대로 유지돼요.
                </p>
              </div>
              <input
                ref={reattachInputRef}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) handleReattach(f);
                }}
              />
              <button
                type="button"
                disabled={reattachPct !== null}
                onClick={() => reattachInputRef.current?.click()}
                className="flex items-center gap-2 px-5 py-3 rounded-xl bg-[#1A3FAA] text-white text-base font-semibold hover:bg-[#2B52CC] transition shadow-md shadow-blue-200 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {reattachPct !== null ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    올리는 중… {reattachPct}%
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4" />
                    원본 PDF 다시 올리기
                  </>
                )}
              </button>
              <p className="text-[#8B96B0] text-xs">{doc.originalFileName} · {doc.pageCount}페이지</p>
              {reattachError && <p className="text-sm text-red-500">{reattachError}</p>}
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-[#8B96B0] text-base">
              PDF를 불러올 수 없습니다.
            </div>
          )}
        </div>
      </div>

      {/* ── Divider (드래그로 크기 조절, 더블클릭 시 기본값) ───────── */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="PDF와 학습 패널 크기 조절"
        aria-valuemin={SPLIT_MIN}
        aria-valuemax={SPLIT_MAX}
        aria-valuenow={Math.round(splitPct)}
        tabIndex={0}
        title="드래그해서 크기 조절 · 더블클릭하면 원래대로"
        onPointerDown={onDividerPointerDown}
        onPointerMove={onDividerPointerMove}
        onPointerUp={onDividerPointerUp}
        onPointerCancel={onDividerPointerUp}
        onDoubleClick={resetSplit}
        onKeyDown={onDividerKeyDown}
        className="group relative z-[60] w-2 -mx-[3px] shrink-0 cursor-col-resize touch-none flex items-center justify-center outline-none"
      >
        <div
          className={`absolute inset-y-0 left-1/2 -translate-x-1/2 transition-all ${
            dragging ? "w-[3px] bg-[#1A3FAA]" : "w-px bg-[#D1D9F0] group-hover:w-[3px] group-hover:bg-[#A8B8E8] group-focus-visible:w-[3px] group-focus-visible:bg-[#1A3FAA]"
          }`}
        />
        <div
          className={`relative h-10 w-[7px] rounded-full border flex flex-col items-center justify-center gap-[3px] transition ${
            dragging
              ? "bg-[#1A3FAA] border-[#1A3FAA]"
              : "bg-white border-[#D1D9F0] shadow-sm group-hover:border-[#A8B8E8]"
          }`}
        >
          {[0, 1, 2].map((i) => (
            <span key={i} className={`block w-[3px] h-[3px] rounded-full ${dragging ? "bg-white" : "bg-[#8B96B0]"}`} />
          ))}
        </div>
      </div>

      {/* ── Right: Study tabs ─────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 bg-[#F0F4FF]">
        {/* Tab bar */}
        <div className="flex items-center gap-1 px-4 py-2.5 border-b border-[#D1D9F0] bg-white overflow-x-auto shrink-0 scrollbar-none shadow-sm">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`shrink-0 px-4 py-2 rounded-lg text-sm font-semibold transition whitespace-nowrap ${
                activeTab === tab.key
                  ? "bg-[#1A3FAA] text-white shadow-sm"
                  : "text-[#5B6887] hover:text-[#1A3FAA] hover:bg-[#EEF2FF]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content — always mounted to preserve state */}
        <div className="flex-1 overflow-hidden relative">
          <div className={`h-full overflow-y-auto ${activeTab === "summary"     ? "" : "hidden"}`}><SummaryTab     documentId={id} pageCount={doc.pageCount} /></div>
          <div className={`h-full overflow-y-auto ${activeTab === "exam-points" ? "" : "hidden"}`}><ExamPointsTab  documentId={id} /></div>
          <div className={`h-full overflow-hidden ${activeTab === "mindmap"     ? "" : "hidden"}`}><MindmapTab     documentId={id} /></div>
          <div className={`h-full overflow-y-auto ${activeTab === "quiz"        ? "" : "hidden"}`}><QuizTab        documentId={id} /></div>
          <div className={`h-full overflow-y-auto ${activeTab === "flashcards"  ? "" : "hidden"}`}><FlashcardsTab  documentId={id} /></div>
          <div className={`h-full overflow-hidden ${activeTab === "notes"       ? "" : "hidden"}`}><NotesTab       documentId={id} pageCount={doc.pageCount} onJumpToPage={doc.fileType === "PDF" && !isIOS ? jumpPdfTo : undefined} /></div>
          <div className={`h-full overflow-hidden ${activeTab === "tutor"       ? "" : "hidden"}`}><TutorTab       documentId={id} onJumpToPage={doc.fileType === "PDF" && !isIOS ? jumpPdfTo : undefined} /></div>
        </div>
      </div>
    </div>
  );
}
