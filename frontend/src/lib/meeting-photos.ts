import type { MeetingPhoto, PhotoFaceResult } from "../demo-data";
import { supabase } from "./supabaseClient";

const PHOTO_BUCKET = "meeting-photos";
const MAX_PHOTO_SIZE = 10 * 1024 * 1024;
export const MEETING_PHOTO_ACCEPT = ".jpg,.jpeg,.png,image/jpeg,image/png";

export function isSupportedMeetingPhoto(file: File) {
  return (
    file.size > 0 &&
    file.size <= MAX_PHOTO_SIZE &&
    /\.(jpe?g|png)$/i.test(file.name)
  );
}

type PhotoMetadata = {
  contentType: "image/jpeg" | "image/png";
  extension: "jpg" | "png";
  takenAtLocal: string | null;
  takenAt: string | null;
  timezone: string | null;
  latitude: number | null;
  longitude: number | null;
};

type MeetingPhotoRow = {
  photo_id: string;
  storage_path: string;
  file_name: string | null;
  consent: boolean;
  reviewed?: boolean;
  taken_at_local: string | null;
  taken_at: string | null;
  timezone: string | null;
  latitude: number | null;
  longitude: number | null;
  address?: string | null;
  address_status: MeetingPhoto["addressStatus"] | null;
};

async function extractMeetingPhotoMetadata(file: File): Promise<PhotoMetadata> {
  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(
    /\/+$/,
    "",
  );
  if (!apiBaseUrl) {
    if (import.meta.env.DEV) console.error("VITE_API_BASE_URL이 설정되지 않았습니다.");
    throw new Error("지금은 사진을 등록할 수 없습니다. 잠시 후 다시 시도해 주세요.");
  }

  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) {
    throw new Error("사진을 등록하려면 다시 로그인해 주세요.");
  }

  const form = new FormData();
  form.append("file", file);

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/api/photos/metadata`, {
      method: "POST",
      headers: { Authorization: `Bearer ${data.session.access_token}` },
      body: form,
      signal: AbortSignal.timeout(65_000),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(
        "사진 분석 응답 시간이 초과됐습니다. 잠시 후 다시 시도해 주세요.",
      );
    }
    throw new Error("잠시 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
  }

  if (response.status === 401) {
    throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
  }

  if (!response.ok) {
    if (import.meta.env.DEV) {
      console.error("사진 등록 요청 실패", response.status, await response.json().catch(() => null));
    }
    if (response.status === 413 || response.status === 415) {
      throw new Error("10 MB 이하의 JPEG 또는 PNG 사진을 선택해 주세요.");
    }
    if (response.status === 400) {
      throw new Error("사진을 읽을 수 없습니다. 다른 사진을 선택해 주세요.");
    }
    throw new Error("사진을 등록하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }

  return response.json();
}

export async function saveMeetingPhoto(
  teamId: string,
  meetingId: string,
  file: File,
  consent: boolean,
) {
  if (!consent) throw new Error("사진 및 촬영 정보 저장에 동의해 주세요.");
  if (!isSupportedMeetingPhoto(file)) {
    throw new Error("10 MB 이하의 원본 JPEG 또는 PNG 사진을 선택해 주세요.");
  }

  const metadata = await extractMeetingPhotoMetadata(file);
  const photoId = crypto.randomUUID();

  // 서버에서 확인한 이미지 형식으로 저장 경로를 만든다.
  const path = `${teamId}/${meetingId}/${photoId}.${metadata.extension}`;

  const photo: MeetingPhotoRow & { team_id: string; meeting_id: string } = {
    photo_id: photoId,
    team_id: teamId,
    meeting_id: meetingId,
    storage_path: path,
    file_name: file.name,
    consent,
    taken_at_local: metadata.takenAtLocal,
    taken_at: metadata.takenAt,
    timezone: metadata.timezone,
    latitude: metadata.latitude,
    longitude: metadata.longitude,
    address_status: metadata.latitude === null ? "missing-gps" : null,
  };

  const bucket = supabase.storage.from(PHOTO_BUCKET);
  const { error: uploadError } = await bucket.upload(path, file, {
    contentType: metadata.contentType,
    upsert: false,
  });
  if (uploadError) {
    if (import.meta.env.DEV) console.error("사진 업로드 실패", uploadError);
    throw new Error("사진을 저장하지 못했습니다. 다시 시도해 주세요.");
  }

  const { error: saveError } = await supabase
    .from("meeting_photos")
    .insert(photo);
  if (saveError) {
    const { error: cleanupError } = await bucket.remove([path]);
    if (import.meta.env.DEV) console.error("사진 정보 저장 실패", saveError, cleanupError);
    throw new Error("사진을 저장하지 못했습니다. 다시 시도해 주세요.");
  }

  return photo;
}

export function toMeetingPhoto(row: MeetingPhotoRow): MeetingPhoto {
  return {
    id: row.photo_id,
    name: row.file_name ?? "회의 사진",
    storagePath: row.storage_path,
    example: false,
    reviewed: row.reviewed ?? false,
    consent: row.consent,
    takenAt: row.taken_at ?? undefined,
    takenAtLocal: row.taken_at_local ?? undefined,
    timezone: row.timezone ?? undefined,
    latitude: row.latitude ?? undefined,
    longitude: row.longitude ?? undefined,
    address: row.address ?? undefined,
    addressStatus: row.address_status ?? undefined,
    faces: [],
  };
}

export type PhotoAddressResult = {
  status: "found" | "missing-gps" | "not-found" | "error";
  address: string | null;
};

async function fetchPhotoResource(
  photoId: string,
  resource: "address" | "map" | "face-matches" | "face-review",
  signal: AbortSignal,
  init?: RequestInit,
): Promise<Response> {
  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(
    /\/+$/,
    "",
  );
  if (!apiBaseUrl) {
    if (import.meta.env.DEV) console.error("VITE_API_BASE_URL이 설정되지 않았습니다.");
    throw new Error("지금은 사진 정보를 가져올 수 없습니다. 잠시 후 다시 시도해 주세요.");
  }

  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) {
    throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
  }

  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${data.session.access_token}`);

  let response: Response;
  try {
    response = await fetch(
      `${apiBaseUrl}/api/photos/${encodeURIComponent(photoId)}/${resource}`,
      {
        ...init,
        headers,
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
      },
    );
  } catch (cause) {
    if (signal.aborted) throw cause;
    if (cause instanceof DOMException && cause.name === "TimeoutError") {
      throw new Error("처리 시간이 길어지고 있습니다. 잠시 후 다시 시도해 주세요.");
    }
    throw new Error("잠시 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
  }

  if (response.status === 401) {
    throw new Error("로그인이 만료됐습니다. 다시 로그인해 주세요.");
  }
  return response;
}

export async function getMeetingPhotoAddress(
  photoId: string,
  signal: AbortSignal,
): Promise<PhotoAddressResult> {
  const response = await fetchPhotoResource(photoId, "address", signal);
  if (!response.ok) throw new Error("주소 조회에 실패했습니다.");
  return response.json();
}

export async function getMeetingPhotoMap(
  photoId: string,
  signal: AbortSignal,
): Promise<Blob> {
  const response = await fetchPhotoResource(photoId, "map", signal);
  if (!response.ok) throw new Error("지도를 불러오지 못했습니다.");
  return response.blob();
}

export async function compareMeetingPhotoFaces(
  photoId: string,
  signal: AbortSignal,
): Promise<PhotoFaceResult> {
  const response = await fetchPhotoResource(photoId, "face-matches", signal, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmed: true }),
  });
  if (response.status === 404) {
    throw new Error("대조할 회의 사진을 찾을 수 없습니다.");
  }
  if (response.status === 429) {
    throw new Error("다른 얼굴 대조를 처리 중입니다. 잠시 후 다시 시도해 주세요.");
  }
  if (!response.ok) {
    if (import.meta.env.DEV) console.error("얼굴 대조 요청 실패", response.status);
    throw new Error("얼굴을 비교하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  return response.json();
}

export async function getMeetingPhotoFaceReview(
  photoId: string,
  signal: AbortSignal,
): Promise<PhotoFaceResult["faces"] | null> {
  const response = await fetchPhotoResource(photoId, "face-review", signal);
  if (!response.ok) throw new Error("저장된 얼굴 확인 결과를 불러오지 못했습니다.");
  return response.json();
}

export async function saveMeetingPhotoFaceReview(
  photoId: string,
  faces: PhotoFaceResult["faces"],
  signal: AbortSignal,
): Promise<void> {
  const response = await fetchPhotoResource(photoId, "face-review", signal, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(faces),
  });
  if (response.status === 404) {
    throw new Error("회의 사진과 선택한 팀원의 소속을 확인해 주세요.");
  }
  if (!response.ok) throw new Error("얼굴 확인 결과를 저장하지 못했습니다. 다시 시도해 주세요.");
}

export async function getMeetingPhotoUrl(path: string) {
  const { data, error } = await supabase.storage
    .from(PHOTO_BUCKET)
    .createSignedUrl(path, 3600);

  if (error || !data?.signedUrl) {
    if (import.meta.env.DEV) console.error("사진 열기 실패", error);
    throw new Error("사진을 열 수 없습니다.");
  }

  return data.signedUrl;
}

export async function deleteSavedMeetingPhoto(
  teamId: string,
  meetingId: string,
  photo: MeetingPhoto,
) {
  if (!photo.storagePath) return;

  const { error: storageError } = await supabase.storage
    .from(PHOTO_BUCKET)
    .remove([photo.storagePath]);

  if (storageError) {
    if (import.meta.env.DEV) console.error("사진 삭제 실패", storageError);
    throw new Error("사진을 삭제하지 못했습니다. 다시 시도해 주세요.");
  }

  const { data, error } = await supabase
    .from("meeting_photos")
    .delete()
    .eq("team_id", teamId)
    .eq("meeting_id", meetingId)
    .eq("photo_id", photo.id)
    .select("photo_id")
    .maybeSingle();

  if (error || !data) {
    if (import.meta.env.DEV) console.error("사진 정보 삭제 실패", error);
    throw new Error("사진 정보를 삭제하지 못했습니다. 목록을 새로고침해 확인해 주세요.");
  }
}
