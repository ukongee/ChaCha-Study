import { isAxiosError } from "axios";

/** 생성형 AI 요청은 오래 걸리므로 axios 기본(120초)보다 길게 기다린다. */
export const AI_TIMEOUT = 300_000;

/** API 오류를 사용자에게 보여줄 한국어 메시지로 변환 */
export function errorMessage(e: unknown, fallback: string): string {
  if (isAxiosError(e)) {
    if (e.code === "ECONNABORTED") return "응답 시간이 초과되었습니다. 잠시 후 다시 시도해주세요.";
    const status = e.response?.status;
    if (status === 504) return "AI 응답이 너무 오래 걸려 중단되었습니다. 다시 시도해주세요.";
    const data = e.response?.data;
    if (typeof data === "string" && data.trim() && data.length < 300 && !data.trimStart().startsWith("<")) {
      return data;
    }
    if (status === 400 || status === 401) return "AI API 키를 확인해주세요.";
  }
  return fallback;
}
