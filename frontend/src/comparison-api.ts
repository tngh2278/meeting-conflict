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

  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(65_000)]);
  let response: Response;
  try {
    const sendComparison = () =>
      fetch(`${baseUrl}/api/decisions/compare`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${data.session.access_token}`,
        },
        body: JSON.stringify({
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
        }),
        signal: requestSignal,
      });

    response = await sendComparison();
    // 일시적인 서버 오류만 간격을 두고 최대 세 번 재시도한다.
    for (const delay of [1_000, 2_000, 4_000]) {
      if (![502, 503, 504].includes(response.status)) break;
      void response.body?.cancel().catch(() => {});
      await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
      requestSignal.throwIfAborted();
      response = await sendComparison();
    }
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("비교 시간이 초과됐습니다. 다시 비교해 주세요.");
    }
    throw new Error(
      "잠시 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 다시 비교해 주세요.",
    );
  }
  if (response.status === 401)
    throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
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
    throw new Error(
      "결정 비교 결과를 가져오지 못했습니다. 다시 비교해 주세요.",
    );
  }
  return response.json();
}
