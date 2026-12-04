import { useEffect, useRef, useState } from "react";
import type { MeetingPhoto, Member } from "./demo-data";
import {
  compareMeetingPhotoFaces,
  getMeetingPhotoFaceReview,
  saveMeetingPhotoFaceReview,
} from "./lib/meeting-photos";

export default function MeetingPhotoFaceReview({
  photo,
  members,
  previewUrl,
  onChange,
}: {
  photo: MeetingPhoto;
  members: Member[];
  previewUrl?: string;
  onChange: (photo: MeetingPhoto) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const shouldRestore = photo.reviewed && !photo.faceReview;
  const [loadingReview, setLoadingReview] = useState(shouldRestore);
  const [storedReview, setStoredReview] = useState<MeetingPhoto["faceReview"]>();
  const busy = comparing || saving || loadingReview;
  const [error, setError] = useState("");
  const request = useRef<AbortController>(null);
  const selectors = useRef<(HTMLSelectElement | null)[]>([]);
  const review = photo.faceReview ?? storedReview;
  const result = review?.result;
  const comparison = result && "referenceUserIds" in result ? result : undefined;
  const names = new Map(members.map((member) => [member.id, member.name]));

  const missing = comparison?.referenceUserIds
    .filter((id) => !comparison.faces.some((face) => face.userId === id))
    .map((id) => names.get(id))
    .filter(Boolean);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!shouldRestore) return;

    const controller = new AbortController();
    void getMeetingPhotoFaceReview(photo.id, controller.signal).then(
      (faces) => {
        if (controller.signal.aborted) return;
        if (faces?.length) {
          setStoredReview({
            result: { faces: faces.map(({ bounds }) => ({ userId: null, bounds })) },
            choices: faces.map(({ userId }) => userId ?? null),
          });
        }
        setLoadingReview(false);
      },
      (cause) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "검수 결과를 불러오지 못했습니다.");
        setLoadingReview(false);
      },
    );

    return () => controller.abort();
  }, [photo.id, shouldRestore]);

  async function compare() {
    if (!consent || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setComparing(true);
    setError("");

    try {
      const matches = await compareMeetingPhotoFaces(photo.id, controller.signal);
      if (!controller.signal.aborted) {
        onChange({
          ...photo,
          reviewed: false,
          faceReview: { result: matches, choices: matches.faces.map(() => undefined) },
        });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "얼굴 대조에 실패했습니다.");
      }
    } finally {
      if (!controller.signal.aborted) setComparing(false);
    }
  }

  function choose(index: number, userId: string | null) {
    if (!review) return;
    const choices = [...review.choices];
    choices[index] = userId;
    onChange({ ...photo, reviewed: false, faceReview: { ...review, choices } });
  }

  const canFinish = Boolean(review?.result.faces.length && review.result.faces.every((_, index) => {
    const chosen = review.choices[index];
    return chosen === null || (chosen !== undefined && names.has(chosen));
  }));

  async function finishReview() {
    if (busy || !review || !canFinish) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError("");

    const faces = review.result.faces.map(({ bounds }, index) => ({
      bounds,
      userId: review.choices[index] ?? null,
    }));

    try {
      await saveMeetingPhotoFaceReview(photo.id, faces, controller.signal);
      if (!controller.signal.aborted) {
        onChange({ ...photo, reviewed: true, faceReview: review });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "검수 결과를 저장하지 못했습니다.");
      }
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <>
      <label className="check-line">
        <input
          type="checkbox"
          checked={consent}
          disabled={busy}
          onChange={(event) => setConsent(event.target.checked)}
        />
        사진 속 인물에게 얼굴을 비교하고 확인 결과를 팀에 저장하는 것에 동의를 받았습니다.
      </label>
      <button
        type="button"
        className="button button-secondary"
        disabled={!consent || busy}
        onClick={() => void compare()}
      >
        {comparing ? "얼굴 대조 중…" : result ? "다시 대조" : "얼굴 대조 시작"}
      </button>
      {error && <p className="error-message" role="alert">{error}</p>}
      {loadingReview && <p className="small muted">확인 결과를 불러오는 중…</p>}
      {shouldRestore && !loadingReview && !review && !error && (
        <p className="small muted">저장된 얼굴 확인 결과가 없습니다.</p>
      )}
      {review && (
        <div className="stack">
          {review.result.faces.length === 0 ? (
            <p>사진에서 얼굴을 찾지 못했습니다.</p>
          ) : (
            <p className="small muted">
              얼굴마다 팀원을 선택하거나 미확인으로 남겨 주세요.
            </p>
          )}
          {review.result.faces.length > 0 && comparison?.referenceUserIds.length === 0 && (
            <p className="small muted">
              {comparison.registeredReferenceCount === 0
                ? "팀원이 내 정보에서 기준 사진을 등록하면 얼굴을 비교할 수 있습니다."
                : "기준 사진에 얼굴이 한 명만 선명하게 나오도록 바꿔 주세요."}
            </p>
          )}
          {previewUrl && review.result.faces.length > 0 && (
            <div className="face-review-photo">
              <img src={previewUrl} alt={photo.name} />
              {review.result.faces.map(({ bounds }, index) => bounds && (
                <button
                  key={index}
                  type="button"
                  className="face-review-box"
                  aria-label={`얼굴 ${index + 1} 팀원 선택`}
                  disabled={busy}
                  style={{
                    left: `${bounds.x * 100}%`,
                    top: `${bounds.y * 100}%`,
                    width: `${bounds.width * 100}%`,
                    height: `${bounds.height * 100}%`,
                  }}
                  onClick={() => selectors.current[index]?.focus()}
                >
                  <span>{index + 1}</span>
                </button>
              ))}
            </div>
          )}
          {review.result.faces.map((face, index) => {
            const candidate = face.userId ? names.get(face.userId) : undefined;
            const chosen = review.choices[index];
            const value = chosen === null ? "" : chosen && names.has(chosen) ? chosen : "pending";
            return (
              <div className="face-row" key={index}>
                <span className="avatar">{index + 1}</span>
                <label className="face-description" htmlFor={`face-choice-${index}`}>
                  <strong>얼굴 {index + 1}</strong>
                  {comparison && (
                    <span className="small muted" style={{ display: "block" }}>
                      {candidate ? `일치 후보 · ${candidate}` : "일치 후보 없음"}
                    </span>
                  )}
                </label>
                <select
                  id={`face-choice-${index}`}
                  ref={(node) => { selectors.current[index] = node; }}
                  value={value}
                  disabled={busy}
                  onChange={(event) => choose(index, event.target.value || null)}
                >
                  <option value="pending" disabled>
                    {chosen && !names.has(chosen) ? "현재 팀에 없는 팀원" : "팀원 선택"}
                  </option>
                  <option value="">미확인</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>{member.name}</option>
                  ))}
                </select>
              </div>
            );
          })}
          {!!missing?.length && (
            <p className="small muted">일치 후보가 나오지 않은 팀원 · {missing.join(", ")}</p>
          )}
          {review.result.faces.length > 0 && (
            <div className="row-between">
              <p className="small muted">저장한 얼굴 확인 결과는 같은 팀원이 볼 수 있습니다.</p>
              <button
                type="button"
                className="button button-primary"
                disabled={busy || !canFinish || photo.reviewed}
                onClick={() => void finishReview()}
              >
                {saving ? "저장 중…" : photo.reviewed ? "저장됨" : "확인 결과 저장"}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
