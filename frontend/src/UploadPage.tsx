import {
  isSupportedMeetingPhoto,
  MEETING_PHOTO_ACCEPT,
} from "./lib/meeting-photos";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import Modal from "./components/Modal";
import {
  analyzeDocument,
  extractMeetingInfo,
  type MeetingAnalysis,
} from "./document-api";
import type { Project, UploadDraft } from "./demo-data";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

function UploadPage({
  onSave,
  onCancel,
  projects,
  onCreateProject,
}: {
  onSave: (draft: UploadDraft) => Promise<void>;
  onCancel: () => void;
  // 등록 단계에서 관련 프로젝트를 지정해야 같은 프로젝트의 기존 결정과
  // 중복·충돌 비교가 바로 실행된다.
  projects: Project[];
  onCreateProject: (name: string) => Promise<string | null>;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef("");
  const uploadRequest = useRef<AbortController | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [meetingTitle, setMeetingTitle] = useState("");
  const [meetingDate, setMeetingDate] = useState("");
  const [meetingTime, setMeetingTime] = useState("");
  const [attendeeText, setAttendeeText] = useState("");
  const [classifying, setClassifying] = useState(false);
  const [infoNote, setInfoNote] = useState("");
  const [tags, setTags] = useState("");
  const [error, setError] = useState("");
  const [location, setLocation] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoConsent, setPhotoConsent] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);

  useEffect(
    () => () => {
      URL.revokeObjectURL(previewRef.current);
      uploadRequest.current?.abort();
    },
    [],
  );

  function selectFile(file: File) {
    setError("");
    URL.revokeObjectURL(previewRef.current);
    previewRef.current = "";
    setPreviewUrl("");
    setPreviewText("");

    if (!/\.(pdf|txt)$/i.test(file.name)) {
      setSelectedFile(null);
      setError("PDF 또는 TXT 파일만 선택할 수 있습니다.");
      return;
    }

    if (file.size === 0) {
      setSelectedFile(null);
      setError("내용이 없는 파일입니다. 다른 파일을 선택해 주세요.");
      return;
    }

    if (file.size > MAX_FILE_SIZE) {
      setSelectedFile(null);
      setError("파일 크기는 최대 10 MB까지 가능합니다.");
      return;
    }

    setInfoNote("");
    if (selectedFile) {
      setMeetingDate("");
      setMeetingTime("");
      setLocation("");
      setAttendeeText("");
    }
    setSelectedFile(file);
    const isPdf = /\.pdf$/i.test(file.name);
    const url = URL.createObjectURL(
      new Blob([file], {
        type: isPdf ? "application/pdf" : "text/plain;charset=utf-8",
      }),
    );
    previewRef.current = url;
    setPreviewUrl(url);
    if (!isPdf)
      void file.text().then((text) => {
        if (previewRef.current === url) setPreviewText(text);
      });
  }

  function resetForm() {
    setSelectedFile(null);
    URL.revokeObjectURL(previewRef.current);
    previewRef.current = "";
    setPreviewUrl("");
    setPreviewText("");
    setMeetingTitle("");
    setMeetingDate("");
    setMeetingTime("");
    setAttendeeText("");
    setInfoNote("");
    setTags("");
    setError("");
    setLocation("");
    setPhotos([]);
    setProjectId("");
    setProjectError(null);

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  async function handleExtractMeetingInfo() {
    if (!selectedFile || uploadRequest.current) return;

    setError("");
    setInfoNote("");

    const request = new AbortController();
    uploadRequest.current = request;
    setClassifying(true);

    try {
      const info = await extractMeetingInfo(selectedFile, request.signal);
      if (request.signal.aborted) return;

      // 사용자가 입력한 내용은 유지하고 빈 칸만 채운다.
      setMeetingDate((current) => current || info.date || "");
      setMeetingTime((current) => current || info.time || "");
      setLocation((current) =>
        current.trim() ? current : info.location || "",
      );
      setAttendeeText((current) =>
        current.trim() ? current : info.attendees.join(", "),
      );

      setInfoNote(
        info.date || info.time || info.location || info.attendees.length
          ? "문서에서 기본 정보를 읽었습니다. 입력란을 확인해 주세요."
          : "문서에서 기본 정보를 찾지 못했습니다. 직접 입력해 주세요.",
      );
    } catch (error) {
      if (!request.signal.aborted) {
        setError(
          error instanceof Error
            ? error.message
            : "회의 기본 정보를 읽지 못했습니다.",
        );
      }
    } finally {
      uploadRequest.current = null;
      if (!request.signal.aborted) setClassifying(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploadRequest.current) return;
    setError("");

    if (!selectedFile) {
      setError("회의록 파일을 먼저 선택해 주세요.");
      return;
    }

    if (!meetingTitle.trim()) {
      setError("회의 제목을 입력해 주세요.");
      return;
    }

    if (!meetingDate) {
      setError("회의일을 선택해 주세요.");
      return;
    }

    if (photos.length && !photoConsent) {
      setError("사진 원본과 촬영 정보 저장에 동의해 주세요.");
      return;
    }
    // 결정 후보가 만들어질 회의록의 관련 프로젝트를 여기서 지정한다.
    // 프로젝트가 없으면 같은 주제의 기존 결정과 비교(중복·충돌 감지)가
    // 실행되지 않으므로 선택을 강제한다 (검토 화면에서도 바꿀 수 있다).
    if (!projectId) {
      setError("관련 프로젝트를 선택해 주세요. 없으면 새로 추가할 수 있습니다.");
      return;
    }
    const request = new AbortController();
    uploadRequest.current = request;
    setUploading(true);
    try {
      let analysis: MeetingAnalysis | undefined;
      let analysisError = "";
      try {
        analysis = await analyzeDocument(selectedFile, request.signal);
      } catch (analyzeError) {
        // 분석에 실패하면 원본부터 저장하고 상세 화면에서 재시도할 수 있게 한다.
        if (request.signal.aborted) return;
        analysisError =
          analyzeError instanceof Error
            ? analyzeError.message
            : "회의록 분석에 실패했습니다.";
      }
      await onSave({
        file: selectedFile,
        title: meetingTitle.trim(),
        date: meetingDate,
        time: meetingTime,
        attendees: [
          ...new Set(
            attendeeText
              .split(/[,，、;·]/)
              .map((name) => name.trim())
              .filter(Boolean),
          ),
        ],
        location,
        tags,
        projectId,
        example: false,
        extractedDocument: analysis?.extractedDocument,
        analysis,
        analysisError,
        photos,
        photoConsent,
      });
    } catch (saveError) {
      if (!request.signal.aborted) {
        setError(
          saveError instanceof Error
            ? saveError.message
            : "회의록 저장에 실패했습니다. 다시 시도해 주세요.",
        );
      }
    } finally {
      uploadRequest.current = null;
      if (!request.signal.aborted) setUploading(false);
    }
  }

  return (
    <>
      <div className="page-heading">
        <h1>회의록 등록</h1>
        <p>
          회의록에서 결정 사항·담당자·마감일을 추출하고 원문과 함께 확인합니다.
        </p>
      </div>

      <form
        className="upload-form"
        onSubmit={handleSubmit}
        aria-busy={uploading || classifying}
      >
        <fieldset
          className="upload-form upload-fields"
          disabled={uploading || classifying}
        >
          <section className="upload-card" aria-labelledby="file-heading">
            <h2 id="file-heading">
              {selectedFile ? selectedFile.name : "회의록 파일을 선택하세요"}
            </h2>

            <p className="file-description">
              {selectedFile
                ? `${selectedFile.name.split(".").pop()?.toUpperCase()} · ${(selectedFile.size / 1024).toFixed(1)} KB · 선택 완료`
                : "텍스트가 있는 PDF 또는 TXT · 최대 10 MB"}
            </p>

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt"
              aria-label="회의록 파일 선택"
              hidden
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];

                if (file) {
                  selectFile(file);
                }

                event.currentTarget.value = "";
              }}
            />

            <div className="file-actions">
              <button
                type="button"
                className="button button-secondary file-button"
                onClick={() => fileInputRef.current?.click()}
              >
                {selectedFile ? "파일 다시 선택" : "파일 선택"}
              </button>


              {selectedFile && previewUrl && (
                <button
                  type="button"
                  className="button button-secondary file-button"
                  onClick={() => setPreviewOpen(true)}
                >
                  원문 미리보기
                </button>
              )}
            </div>
          </section>

          <div className="row-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={!selectedFile}
              onClick={handleExtractMeetingInfo}
            >
              {classifying ? "기본 정보 읽는 중…" : "기본 정보 자동 채우기"}
            </button>
          </div>

          {infoNote && (
            <p className="small muted" role="status">
              {infoNote}
            </p>
          )}

          <div className="field-row">
            <div className="field">
              <label htmlFor="meeting-title">회의 제목</label>
              <input
                id="meeting-title"
                type="text"
                placeholder="행사 준비 회의"
                value={meetingTitle}
                onChange={(event) => setMeetingTitle(event.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="meeting-date">회의일</label>
              <input
                id="meeting-date"
                type="date"
                value={meetingDate}
                onChange={(event) => setMeetingDate(event.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="meeting-location">
              회의 장소 <span className="muted">선택</span>
            </label>
            <input
              id="meeting-location"
              value={location}
              onChange={(event) => setLocation(event.target.value)}
              placeholder="사용자가 확인한 회의 장소"
            />
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="meeting-time">회의 시작 시각</label>
              <input
                id="meeting-time"
                type="time"
                value={meetingTime}
                onChange={(event) => setMeetingTime(event.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="meeting-attendees">참석자</label>
              <input
                id="meeting-attendees"
                value={attendeeText}
                onChange={(event) => setAttendeeText(event.target.value)}
                placeholder="김팀장, 박대리, 최사원"
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="meeting-tags">태그</label>
            <input
              id="meeting-tags"
              type="text"
              placeholder="#행사준비  #마감변경"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="meeting-project">
              관련 프로젝트 <span className="required">필수</span>
            </label>
            <div className="row-actions">
              <select
                id="meeting-project"
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value);
                  setProjectError(null);
                }}
              >
                <option value="">프로젝트를 선택하세요</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  setProjectError(null);
                  setProjectFormOpen(true);
                }}
              >
                프로젝트 추가
              </button>
            </div>
            {projects.length === 0 && (
              <p className="small muted">
                아직 프로젝트가 없습니다. “프로젝트 추가”로 먼저 만들어 주세요.
              </p>
            )}
            {projectError && (
              <p className="error-message" role="alert">
                {projectError}
              </p>
            )}
          </div>

          <section
            className="card stack"
            aria-labelledby="photo-upload-heading"
          >
            <div>
              <h2 id="photo-upload-heading">
                회의 사진 첨부 <span className="muted small">선택</span>
              </h2>
              <p className="muted">
                JPEG 또는 PNG 사진을 첨부할 수 있습니다. 사진당 최대 10 MB입니다.
              </p>
            </div>

            <label className="button button-secondary file-label">
              사진 선택
              <input
                hidden
                type="file"
                accept={MEETING_PHOTO_ACCEPT}
                multiple
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  event.target.value = "";

                  if (selected.some((file) => !isSupportedMeetingPhoto(file))) {
                    setError(
                      "회의 사진은 10 MB 이하의 원본 JPEG 또는 PNG 파일만 선택할 수 있습니다.",
                    );
                    return;
                  }

                  setError("");
                  setPhotos((previous) => [...previous, ...selected]);
                }}
              />
            </label>

            {photos.map((photo, index) => (
              <div
                className="row-between file-row"
                key={`${photo.name}-${index}`}
              >
                <span>
                  {photo.name}{" "}
                  <span className="muted">
                    · {(photo.size / 1024).toFixed(0)} KB
                  </span>
                </span>
                <button
                  type="button"
                  className="text-button danger-text"
                  onClick={() =>
                    setPhotos((items) => items.filter((_, i) => i !== index))
                  }
                >
                  제거
                </button>
              </div>
            ))}

            <label className="check-line">
              <input
                type="checkbox"
                checked={photoConsent}
                onChange={(event) => setPhotoConsent(event.target.checked)}
              />
              사진 원본과 촬영 정보 저장에 동의합니다.
            </label>

            <p className="small muted">
              사진과 사진에 기록된 촬영 일시·위치는 팀원과 공유됩니다.
              회의록에서 사진을 삭제할 수 있습니다.
            </p>
          </section>
        </fieldset>

        <p className="form-description">
          등록한 회의록과 분석 결과는 같은 팀에서 확인할 수 있습니다.
          분석을 위해 문서에서 읽은 텍스트를 외부 AI 서비스(Gemini)로 보냅니다.
        </p>

        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}

        {uploading && (
          <p className="notice-message" role="status">
            결정 사항과 후속 업무를 분석하고 있습니다. 최대 1분 정도 걸릴 수
            있습니다.
          </p>
        )}

        <div className="form-actions">
          <button
            type="button"
            className="button button-secondary cancel-button"
            onClick={() => {
              uploadRequest.current?.abort();
              resetForm();
              onCancel();
            }}
          >
            취소
          </button>

          <button
            type="submit"
            className="button button-primary submit-button"
            disabled={uploading || classifying}
          >
            {uploading ? "분석 중…" : "등록하고 분석하기"}
          </button>
        </div>
      </form>
      {projectFormOpen && (
        <ProjectCreateModal
          onClose={() => setProjectFormOpen(false)}
          onCreate={async (name) => {
            const message = await onCreateProject(name);
            if (message) {
              setProjectError(message);
              return null;
            }
            return name;
          }}
          onCreated={() => setProjectFormOpen(false)}
        />
      )}
      {previewOpen && (
        <Modal title="원문 미리보기" wide onClose={() => setPreviewOpen(false)}>
          {/\.pdf$/i.test(selectedFile?.name ?? "") ? (
            <iframe
              className="pdf-preview"
              title="선택한 PDF 원문"
              src={previewUrl}
            />
          ) : (
            <pre className="paper-text">{previewText}</pre>
          )}
        </Modal>
      )}
    </>
  );
}

// 등록 화면 안에서 바로 프로젝트를 만들고 선택 상태로 유지하는 모달.
function ProjectCreateModal({
  onClose,
  onCreate,
  onCreated,
}: {
  onClose: () => void;
  onCreate: (name: string) => Promise<string | null>;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <Modal title="프로젝트 추가" onClose={() => {
      if (!saving) onClose();
    }}>
      <form
        className="stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving || !name.trim()) return;
          setSaving(true);
          try {
            const message = await onCreate(name.trim());
            if (message) {
              setError(message);
              return;
            }
            onCreated();
          } finally {
            setSaving(false);
          }
        }}
      >
        <p className="muted">
          새 프로젝트를 만들면 등록 폼의 선택 목록에 바로 나타납니다. 만든 뒤
          선택해 주세요.
        </p>
        <label className="field">
          <span>프로젝트 이름</span>
          <input
            autoFocus
            required
            maxLength={100}
            value={name}
            disabled={saving}
            placeholder="예: 12월 프로모션"
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        </label>
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary"
            disabled={saving}
            onClick={onClose}
          >
            취소
          </button>
          <button
            type="submit"
            className="button button-primary"
            disabled={saving || !name.trim()}
          >
            {saving ? "추가 중…" : "프로젝트 추가"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default UploadPage;
