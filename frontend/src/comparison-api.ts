import { supabase } from "./lib/supabaseClient";
import type { Candidate, Decision, Evidence, Meeting } from "./demo-data";

export type ComparisonResult = {
  reason: string;
  matches: {
    decisionId: string;
    relation: "DUPLICATE" | "CONFLICT" | "CHANGE" | "REVIEW";
    reason: string;
  }[];
};

export const comparisonLabels = {
  DUPLICATE: "중복 후보",
  CONFLICT: "충돌 후보",
  CHANGE: "명시적 변경 후보",
  REVIEW: "추가 확인 필요",
} as const;

function sourceText(evidence: Evidence, meetings: Meeting[]) {
  const meeting = meetings.find((item) => item.id === evidence.documentId);
  return (
    meeting?.extractedDocument?.pages
      .find((page) => page.pageNumber === evidence.page)
      ?.paragraphs.find(
        (paragraph) => paragraph.paragraphNumber === evidence.paragraph,
      )?.text ?? evidence.quote
  );
}

export async function compareDecision(
  candidate: Candidate,
  existing: Decision[],
  meetings: Meeting[],
  signal: AbortSignal,
): Promise<ComparisonResult> {
  const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, "");
  if (!candidate.projectId) {
    throw new Error(
      "결정 후보의 관련 프로젝트를 선택한 뒤 다시 비교해 주세요.",
    );
  }
  if (!baseUrl) {
    if (import.meta.env.DEV)
      console.error("VITE_API_BASE_URL이 설정되지 않았습니다.");
    throw new Error(
      "지금은 결정을 비교할 수 없습니다. 잠시 후 다시 시도해 주세요.",
    );
  }
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error("다시 로그인해 주세요.");

  const payload = JSON.stringify({
    projectId: candidate.projectId,
    candidate: {
      id: candidate.id,
      projectId: candidate.projectId,
      title: candidate.title,
      owner: candidate.owner,
      dueDate: candidate.dueDate,
      text: sourceText(candidate.evidence, meetings),
      exception: false,
    },
    existing: existing.map((decision) => ({
      id: decision.id,
      projectId: decision.projectId,
      title: decision.title,
      owner: decision.owner,
      dueDate: decision.dueDate,
      text: sourceText(decision.evidence, meetings),
      exception: decision.exception ?? false,
    })),
  });

  const sendComparison = (token: string, timeoutMs: number) =>
    fetch(`${baseUrl}/api/decisions/compare`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: payload,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });

  // 무료 백엔드(Render)의 콜드 스타트(재기동에 수십 초)까지 기다릴 수 있게
  // 시도별 타임아웃을 늘리고(90초), 일시 오류와 타임아웃을 자동 재시도한다.
  const TIMEOUT_MS = 90_000;
  const RETRY_DELAYS = [2_000, 6_000];

  let response: Response;
  try {
    let attempt = 0;
    while (true) {
      response = await sendComparison(
        data.session.access_token,
        attempt === 0 ? TIMEOUT_MS : TIMEOUT_MS,
      );
      // 콜드 스타트 중 발생하는 일시 오류만 간격을 두고 재시도한다.
      if ([502, 503, 504].includes(response.status) && attempt < RETRY_DELAYS.length) {
        void response.body?.cancel().catch(() => {});
        await new Promise<void>((resolve) =>
          window.setTimeout(resolve, RETRY_DELAYS[attempt]),
        );
        signal.throwIfAborted();
        attempt += 1;
        continue;
      }
      break;
    }
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(
        "비교 시간이 초과됐습니다. 서버가 깨어나는 중일 수 있으니 잠시 후 다시 시도해 주세요.",
      );
    }
    throw new Error(
      "잠시 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 다시 비교해 주세요.",
    );
  }
  if (response.status === 401) {
    // 세션이 오래되어 토큰이 만료됐을 수 있다. 한 번 갱신해 재시도한다.
    const { data: refreshed } = await supabase.auth.refreshSession();
    const token = refreshed?.session?.access_token;
    if (!token) throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
    response = await sendComparison(token, TIMEOUT_MS);
    if (response.status === 401)
      throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
  }
  if (!response.ok) {
    if (import.meta.env.DEV) {
      console.error(
        "결정 비교 요청 실패",
        response.status,
        await response.json().catch(() => null),
      );
    }
    if (response.status === 429) {
      throw new Error("비교 요청이 많습니다. 잠시 후 다시 비교해 주세요.");
    }
    if (response.status >= 500) {
      throw new Error(
        "서버가 응답하지 않습니다. 잠시 후 다시 비교해 주세요.",
      );
    }
    throw new Error(
      "결정 비교 결과를 가져오지 못했습니다. 다시 비교해 주세요.",
    );
  }
  return response.json();
}
