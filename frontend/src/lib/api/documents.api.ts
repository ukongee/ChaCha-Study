import apiClient from "./client";
import type { Document } from "@/types/study.types";

function mapDoc(d: Record<string, unknown>): Document {
  return {
    id: d.id as string,
    originalFileName: d.original_file_name as string,
    fileType: d.file_type as Document["fileType"],
    pageCount: d.page_count as number,
    fileSize: d.file_size as number,
    embeddingStatus: d.embedding_status as Document["embeddingStatus"],
    createdAt: d.created_at as string,
  };
}

/** 서명된 URL로 Storage에 직접 PUT. onProgress는 0~1. */
function putToStorage(signedUrl: string, file: File, onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", signedUrl);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    if (onProgress) {
      xhr.upload.addEventListener("progress", (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      });
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`스토리지 업로드 실패: ${xhr.status} ${xhr.responseText}`));
    };
    xhr.onerror = () => reject(new Error("스토리지 업로드 중 네트워크 오류가 발생했습니다."));
    xhr.send(file);
  });
}

export const documentsApi = {
  getDocuments: async (): Promise<Document[]> => {
    const res = await apiClient.get<Record<string, unknown>[]>("/api/documents");
    return res.data.map(mapDoc);
  },

  getDocument: async (id: string): Promise<Document> => {
    const res = await apiClient.get<Record<string, unknown>>(`/api/documents/${id}`);
    return mapDoc(res.data);
  },

  uploadDocument: async (file: File, onProgress?: (pct: number) => void): Promise<Document> => {
    onProgress?.(2);

    // Step 1: Get a signed upload URL (tiny JSON request — bypasses Vercel 4.5MB body limit)
    const { data: signedData } = await apiClient.post<{
      signedUrl: string;
      path: string;
      documentId: string;
      fileType: string;
    }>("/api/documents/signed-url", {
      filename: file.name,
      fileType: file.type,
      fileSize: file.size,
    });

    const { signedUrl, path, documentId, fileType } = signedData;
    onProgress?.(5);

    // Step 2: Upload file directly to Supabase Storage (no Vercel serverless in the path)
    // Progress mapped to 5-80% so the parsing phase has room to animate.
    await putToStorage(signedUrl, file, (f) => onProgress?.(5 + Math.round(f * 75)));

    // Step 3: Parse text + save to DB (can take 10-30s for large files).
    // Slowly tick 80→98% so the bar visibly moves during parsing.
    onProgress?.(80);
    let fake = 80;
    const ticker = setInterval(() => {
      fake = Math.min(fake + 1, 98);
      onProgress?.(fake);
    }, 600);

    try {
      const { data: raw } = await apiClient.post<Record<string, unknown>>(
        "/api/documents/process",
        { path, documentId, filename: file.name, fileType, fileSize: file.size },
        { timeout: 300000 }
      );
      return mapDoc(raw);
    } finally {
      clearInterval(ticker);
    }
  },

  deleteDocument: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/documents/${id}`);
  },

  getNotes: async (id: string): Promise<{ content: string; updated_at: string | null }> => {
    const res = await apiClient.get(`/api/documents/${id}/notes`);
    return res.data;
  },

  saveNotes: async (id: string, content: string): Promise<void> => {
    await apiClient.put(`/api/documents/${id}/notes`, { content });
  },

  /**
   * 보존 기간이 지나 원본이 지워진 PDF 문서에 원본만 다시 붙인다.
   * 학습 결과는 그대로 유지된다. 페이지 수가 다르면 서버가 거절한다(422).
   */
  reattachFile: async (id: string, file: File, onProgress?: (pct: number) => void): Promise<void> => {
    const { data } = await apiClient.post<{ signedUrl: string }>(`/api/documents/${id}/reattach`, {
      fileSize: file.size,
    });
    await putToStorage(data.signedUrl, file, (f) => onProgress?.(Math.round(f * 90)));
    await apiClient.put(`/api/documents/${id}/reattach`, null, { timeout: 120000 });
    onProgress?.(100);
  },

  /** Returns a signed Supabase Storage URL for the PDF file via server */
  getFileUrl: async (id: string): Promise<string> => {
    const res = await apiClient.get<{ url: string }>(`/api/documents/${id}/file-url`);
    return res.data.url;
  },
};
