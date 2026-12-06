/**
 * CNU AI API 클라이언트 (OpenAI 호환)
 * - 사용자 API 키를 헤더로 전달, 서버에 저장하지 않음
 * - Function Calling 지원
 */

import OpenAI from "openai";
import { FALLBACK_MODELS } from "./models";

const DEFAULT_BASE_URL = "https://factchat-cloud.mindlogic.ai/v1/gateway";

/** 게이트웨이 base URL (모델 목록 조회 등 SDK 밖에서도 필요) */
export function getGatewayBaseUrl(): string {
  return process.env.AI_BASE_URL ?? DEFAULT_BASE_URL;
}

export function createAiClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: getGatewayBaseUrl(),
  });
}

/**
 * 요청 헤더의 사용자 API 키. 없으면 그대로 돌려줄 401 응답을 반환한다.
 *   const apiKey = requireApiKey(req);
 *   if (apiKey instanceof Response) return apiKey;
 */
export function requireApiKey(req: Request): string | Response {
  const key = req.headers.get("x-ai-api-key")?.trim();
  if (!key) return new Response("설정에서 CNU AI API 키를 먼저 입력해주세요.", { status: 401 });
  return key;
}

/**
 * 게이트웨이는 제공하지 않는 모델에 본문 없는 404를 반환한다. 그 경우에만
 * FALLBACK_MODELS 순서대로 재시도한다. 404 외의 오류(401/403/413/429/5xx)는
 * 재시도해도 결과가 같으므로 즉시 호출자에게 전달한다.
 * 스트리밍도 404는 첫 응답 전에 나므로 같은 방식이 통한다.
 */
async function withModelFallback<T>(preferred: string, call: (model: string) => Promise<T>): Promise<T> {
  const candidates = [...new Set([preferred, ...FALLBACK_MODELS].filter(Boolean))];
  let lastError: unknown;
  for (const model of candidates) {
    try {
      return await call(model);
    } catch (e) {
      lastError = e;
      if (e instanceof OpenAI.APIError && e.status === 404) {
        console.warn(`[ai] 모델 "${model}" 이(가) 게이트웨이에 없음 (404) — 다음 후보로 재시도`);
        continue;
      }
      throw e;
    }
  }
  throw lastError;
}

type CompletionParams = OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming;
type StreamParams = Omit<OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming, "stream">;

export function createCompletion(ai: OpenAI, params: CompletionParams) {
  return withModelFallback(params.model, (model) => ai.chat.completions.create({ ...params, model }));
}

export function createCompletionStream(ai: OpenAI, params: StreamParams) {
  return withModelFallback(params.model, (model) => ai.chat.completions.create({ ...params, model, stream: true }));
}

/**
 * Function calling 결과(첫 tool call의 arguments)를 파싱한다.
 * 실패하면 사용자에게 보여줄 502 응답을 반환한다 — 출력 한도에 걸린 경우는 따로 안내.
 */
export function parseToolArgs<T>(
  completion: OpenAI.Chat.Completions.ChatCompletion,
  label: string,
  messages: { failed: string; tooLong?: string } = { failed: "AI 응답을 해석하지 못했습니다. 다시 시도해주세요." }
): T | Response {
  const choice = completion.choices?.[0];
  const call = choice?.message?.tool_calls?.[0];
  const args = call && call.type === "function" ? call.function.arguments : undefined;
  const fail = () => {
    console.error(`[${label}] tool call 파싱 실패. finish_reason=${choice?.finish_reason}`);
    const tooLong = choice?.finish_reason === "length";
    return new Response(tooLong ? (messages.tooLong ?? "응답이 너무 길어 잘렸습니다. 범위를 줄여 다시 시도해주세요.") : messages.failed, {
      status: 502,
    });
  };
  if (!args) return fail();
  try {
    return JSON.parse(args) as T;
  } catch {
    return fail();
  }
}

/** 게이트웨이가 돌려준 오류 본문에서 사람이 읽을 메시지를 뽑아낸다 */
function gatewayDetail(e: InstanceType<typeof OpenAI.APIError>): string {
  const body: unknown = e.error;
  if (typeof body === "string") return body;
  if (body && typeof body === "object") {
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === "string") return detail;
    if (detail && typeof detail === "object") {
      const msg = (detail as { message?: unknown }).message;
      if (typeof msg === "string") return msg;
    }
    const msg = (body as { message?: unknown }).message;
    if (typeof msg === "string") return msg;
  }
  return "";
}

/** OpenAI SDK 오류를 적절한 HTTP Response로 변환 */
export function handleAiError(e: unknown): Response {
  if (e instanceof OpenAI.APIError) {
    const detail = gatewayDetail(e);
    const suffix = detail ? ` — ${detail}` : "";

    const msg =
      e.status === 403
        ? "API 키가 유효하지 않거나 해당 모델에 대한 접근 권한이 없습니다."
        : e.status === 401
        ? "API 키 인증에 실패했습니다."
        : e.status === 413
        ? "요청 데이터가 너무 큽니다. 파일이 너무 크거나 텍스트 분량이 많습니다. 더 작은 파일을 사용해주세요."
        : e.status === 404
        ? `AI 게이트웨이에 요청한 모델이 없습니다. 설정 페이지의 "사용 가능한 모델 확인"으로 목록을 확인한 뒤 AI_SMART_MODEL 환경변수로 교체하세요.${suffix}`
        : `AI API 오류 (${e.status}): ${e.message}${suffix}`;

    // 게이트웨이 404를 그대로 404로 흘리면 "우리 라우트가 없다"는 오해를 부른다 → 502로 매핑
    const status =
      e.status === 413 ? 422 : e.status === 404 ? 502 : (e.status ?? 500);

    return new Response(msg, { status });
  }
  throw e;
}
