"use client";

import { useState, useEffect, useRef } from "react";
import apiClient from "@/lib/api/client";
import { AI_TIMEOUT } from "@/lib/errorMessage";
import { getStoredApiKey } from "@/hooks/useApiKey";
import { getDeviceId } from "@/hooks/useDeviceId";
import MarkdownText from "@/components/ui/MarkdownText";
import type { ChatMessage } from "@/types/study.types";
import { Send, Loader2, Trash2, FileText } from "lucide-react";

interface Props {
  documentId: string;
  /** 답변이 인용한 페이지를 누르면 PDF 뷰어를 그 페이지로 이동 */
  onJumpToPage?: (page: number) => void;
}

export default function TutorTab({ documentId, onJumpToPage }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 대화 기록 로드
  useEffect(() => {
    apiClient
      .get(`/api/ai/${documentId}/chat`)
      .then((res) => setMessages(res.data ?? []))
      .catch(() => {})
      .finally(() => setLoadingHistory(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 새 메시지 도착 시 스크롤 (스트리밍 중에는 부드러운 스크롤이 밀리므로 즉시)
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: sending ? "auto" : "smooth" });
  }, [messages, sending]);

  async function sendMessage() {
    const question = input.trim();
    if (!question || sending) return;

    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setSending(true);

    // 낙관적 업데이트
    setMessages((prev) => [...prev, { role: "user", content: question }]);

    // 마지막 assistant 메시지(스트리밍 중인 답변)를 갱신
    const patchAnswer = (patch: (m: ChatMessage) => ChatMessage) =>
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant") return [...prev.slice(0, -1), patch(last)];
        return [...prev, patch({ role: "assistant", content: "" })];
      });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const key = getStoredApiKey();
      if (key) headers["X-AI-Api-Key"] = key;
      const deviceId = getDeviceId();
      if (deviceId) headers["X-Device-Id"] = deviceId;

      const res = await fetch(`/api/ai/${documentId}/chat`, {
        method: "POST",
        headers,
        body: JSON.stringify({ question }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const text = (await res.text().catch(() => "")).trim();
        const msg =
          res.status === 504 ? "답변이 너무 오래 걸려 중단됐습니다. 질문을 조금 좁혀서 다시 물어봐 주세요."
          : text && text.length < 300 && !text.startsWith("<") ? text
          : "답변 생성에 실패했습니다. 다시 시도해주세요.";
        patchAnswer(() => ({ role: "assistant", content: msg }));
        return;
      }

      // NDJSON: {"t":"delta","v":"..."} … {"t":"done","sources":[...]} | {"t":"error","v":"..."}
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: { t: string; v?: string; sources?: ChatMessage["sources"] };
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.t === "delta" && ev.v) {
            const v = ev.v;
            patchAnswer((m) => ({ ...m, content: m.content + v }));
          } else if (ev.t === "done") {
            patchAnswer((m) => ({ ...m, sources: ev.sources ?? [] }));
          } else if (ev.t === "error") {
            const v = ev.v ?? "답변 생성에 실패했습니다.";
            patchAnswer((m) => ({ ...m, content: m.content ? `${m.content}\n\n⚠️ ${v}` : v }));
          }
        }
      }
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === "AbortError";
      patchAnswer((m) => ({
        ...m,
        content: aborted
          ? "답변이 너무 오래 걸려 중단됐습니다. 다시 시도해주세요."
          : "네트워크 오류로 답변을 받지 못했습니다. 다시 시도해주세요.",
      }));
    } finally {
      clearTimeout(timer);
      setSending(false);
    }
  }

  async function clearHistory() {
    try {
      await apiClient.delete(`/api/ai/${documentId}/chat`);
      setMessages([]);
    } catch {}
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  }

  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
    }
  }

  // ── 로딩 중 ──────────────────────────────────────────────────────
  if (loadingHistory) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D1D9F0] bg-white shrink-0">
          <h2 className="text-base font-bold text-[#0F1729]">AI Tutor</h2>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <img src="/chacha.webp" alt="차차" className="w-16 h-16 object-contain animate-pulse" />
          <p className="text-[#5B6887] text-base font-medium">불러오는 중...</p>
        </div>
      </div>
    );
  }

  // ── 채팅 UI ───────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full">
      {/* 헤더 */}
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D1D9F0] bg-white shrink-0">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-bold text-[#0F1729]">AI Tutor</h2>
          <span className="text-xs px-2 py-0.5 rounded-md bg-[#EEF2FF] text-[#1A3FAA] border border-[#A8B8E8] font-medium">
            강의자료 기반
          </span>
        </div>
        <div className="flex items-center gap-2">
          {messages.length > 0 && (
            <button
              onClick={clearHistory}
              className="text-[#8B96B0] hover:text-red-500 transition"
              title="대화 초기화"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* 메시지 목록 */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full gap-4 text-center pb-8">
            <img src="/chacha.webp" alt="차차" className="w-14 h-14 object-contain opacity-60" />
            <div>
              <p className="text-base font-semibold text-[#0F1729] mb-1">무엇이든 물어보세요!</p>
              <p className="text-sm text-[#5B6887]">강의자료 내용을 기반으로 답변드립니다.</p>
            </div>
            <div className="w-full max-w-xs space-y-2 mt-2">
              {[
                "이 강의의 핵심 개념을 설명해줘",
                "시험에 자주 나오는 내용이 뭐야?",
                "헷갈리는 개념 차이를 정리해줘",
              ].map((q) => (
                <button
                  key={q}
                  onClick={() => {
                    setInput(q);
                    textareaRef.current?.focus();
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg bg-[#EEF2FF] border border-[#A8B8E8] text-sm text-[#1A3FAA] hover:bg-[#D1D9F0] transition"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
            {msg.role === "assistant" && (
              <img
                src="/chacha.webp"
                alt="차차"
                className="w-7 h-7 object-contain mr-2 mt-1 shrink-0"
              />
            )}
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-3 ${
                msg.role === "user"
                  ? "bg-[#1A3FAA] text-white rounded-tr-sm shadow-md shadow-blue-200"
                  : "bg-white border border-[#D1D9F0] text-[#1A2050] rounded-tl-sm shadow-sm"
              }`}
            >
              {msg.role === "user" ? (
                <p className="text-sm leading-relaxed whitespace-pre-wrap">{msg.content}</p>
              ) : (
                <MarkdownText content={msg.content} className="text-sm" />
              )}

              {/* 참고 섹션 */}
              {msg.role === "assistant" && msg.sources && msg.sources.length > 0 && (
                <div className="mt-2 pt-2 border-t border-[#D1D9F0]">
                  <p className="text-xs text-[#8B96B0] font-medium mb-1">참고한 곳</p>
                  <div className="flex flex-wrap gap-1">
                    {msg.sources.map((src, j) =>
                      src.page && onJumpToPage ? (
                        <button
                          key={j}
                          onClick={() => onJumpToPage(src.page!)}
                          title="PDF에서 이 페이지 보기"
                          className="flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EEF2FF] text-[#1A3FAA] border border-[#A8B8E8] hover:bg-[#1A3FAA] hover:text-white transition"
                        >
                          <FileText className="w-3 h-3" /> p.{src.page}
                        </button>
                      ) : (
                        <span
                          key={j}
                          className="text-xs px-2 py-0.5 rounded bg-[#EEF2FF] text-[#1A3FAA] border border-[#A8B8E8]"
                        >
                          {src.sectionTitle ?? (src.page ? `p.${src.page}` : "참고")}
                        </span>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}

        {/* 답변 생성 중 */}
        {sending && messages[messages.length - 1]?.role === "user" && (
          <div className="flex justify-start">
            <img
              src="/chacha.webp"
              alt="차차"
              className="w-7 h-7 object-contain mr-2 mt-1 shrink-0 animate-pulse"
            />
            <div className="bg-white border border-[#D1D9F0] rounded-2xl rounded-tl-sm px-4 py-3 shadow-sm">
              <div className="flex items-center gap-1.5">
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="w-2 h-2 rounded-full bg-[#1A3FAA] animate-bounce"
                    style={{ animationDelay: `${i * 150}ms` }}
                  />
                ))}
              </div>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* 입력 영역 */}
      <div className="px-4 py-3 border-t border-[#D1D9F0] bg-white shrink-0">
        <div className="flex items-end gap-2 bg-[#F0F4FF] border border-[#D1D9F0] rounded-2xl px-3 py-2 focus-within:border-[#1A3FAA] transition">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            placeholder="질문을 입력하세요... (Enter 전송, Shift+Enter 줄바꿈)"
            rows={1}
            disabled={sending}
            className="flex-1 bg-transparent text-sm text-[#1A2050] placeholder-[#B0BAD0] resize-none focus:outline-none leading-relaxed"
            style={{ maxHeight: 120, overflowY: "auto" }}
          />
          <button
            onClick={sendMessage}
            disabled={!input.trim() || sending}
            className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#1A3FAA] hover:bg-[#2B52CC] disabled:opacity-40 text-white transition shrink-0"
          >
            {sending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
          </button>
        </div>
        <p className="text-xs text-[#8B96B0] mt-1.5 text-center">
          강의자료를 근거로, 참고한 페이지와 함께 답변합니다
        </p>
      </div>
    </div>
  );
}
