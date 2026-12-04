import { supabase } from "./lib/supabaseClient";

export type QuestionSource = {
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  paragraphNumber: number;
  text: string;
};

export type QuestionAnswer = {
  answer: string;
  sources: QuestionSource[];
};

export async function askQuestion(
  question: string,
  sources: QuestionSource[],
  signal: AbortSignal,
): Promise<QuestionAnswer> {
  const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, "");

  if (!baseUrl) {
    if (import.meta.env.DEV) console.error("VITE_API_BASE_URL이 설정되지 않았습니다.");
    throw new Error("지금은 답변을 받을 수 없습니다. 잠시 후 다시 질문해 주세요.");
  }

  // 현재 로그인한 사용자의 토큰을 가져온다.
  const { data, error } = await supabase.auth.getSession();

  if (error || !data.session) {
    throw new Error("다시 로그인해 주세요.");
  }

  let response: Response;

  try {
    response = await fetch(`${baseUrl}/api/questions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${data.session.access_token}`,
      },
      body: JSON.stringify({ question, sources }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;

    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("답변 시간이 초과됐습니다. 다시 질문해 주세요.");
    }

    throw new Error("잠시 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 다시 질문해 주세요.");
  }

  if (response.status === 401) {
    throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
  }

  if (!response.ok) {
    if (import.meta.env.DEV) {
      console.error("AI 질문 요청 실패", response.status, await response.json().catch(() => null));
    }
    if (response.status === 429) {
      throw new Error("질문이 많이 들어오고 있습니다. 잠시 후 다시 질문해 주세요.");
    }
    throw new Error("답변을 가져오지 못했습니다. 잠시 후 다시 질문해 주세요.");
  }

  return response.json();
}
