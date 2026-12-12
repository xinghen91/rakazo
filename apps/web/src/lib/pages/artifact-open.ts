import { bestEffort } from "@rakazo/logging/best-effort";
import { recheckSessionOnUnauthorized, withSpaceHeaders } from "../query/rpc";

export type ArtifactTarget = { botId: string } | { groupId: string };

export function decodeArtifactBase64(contentBase64: string): Uint8Array {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function encodeArtifactBase64(bytes: Uint8Array): string {
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 16_384)));
  }
  return btoa(parts.join(""));
}

/** Sends the file's bytes as the request body, so a large file is never held as base64. */
export async function uploadArtifactFile(
  target: ArtifactTarget,
  file: Blob,
  meta: { name: string; mimeType: string; clientNonce: string; expectedThreadId?: string },
  spaceId: string | null,
): Promise<{ id: string }> {
  const { name, ...rest } = meta;
  const params = new URLSearchParams({ ...target, ...rest });
  return readArtifactResponse(
    await fetch(`/api/artifacts?${params}`, {
      method: "POST",
      headers: withSpaceHeaders(
        {
          "content-type": "application/octet-stream",
          "x-rakazo-file-name": encodeURIComponent(name),
        },
        spaceId,
      ),
      body: file,
    }),
  ).then((response) => response.json());
}

function artifactPath(target: ArtifactTarget, artifactId: string) {
  const params = new URLSearchParams(target);
  return `/api/artifacts/${encodeURIComponent(artifactId)}?${params}`;
}

export async function fetchArtifactBlob(target: ArtifactTarget, artifactId: string): Promise<Blob> {
  const response = await fetch(artifactPath(target, artifactId), {
    headers: withSpaceHeaders(),
  });
  return (await readArtifactResponse(response)).blob();
}

/** A review pins the bytes to the inspected space, even when chat has another space selected. */
export async function downloadVerifiedArtifact(
  spaceId: string,
  file: { artifactId: string; botId: string; name: string; size: number; sha256: string },
  signal: AbortSignal,
) {
  if (!spaceId || !crypto.subtle) return false;
  const response = await fetch(artifactPath({ botId: file.botId }, file.artifactId), {
    headers: withSpaceHeaders(undefined, spaceId),
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    recheckSessionOnUnauthorized(response.status);
    return false;
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== file.size || signal.aborted) return false;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const actual = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (actual !== file.sha256 || signal.aborted) return false;
  downloadBlob(file.name, new Blob([bytes], { type: "application/octet-stream" }));
  return true;
}

async function readArtifactResponse(response: Response): Promise<Response> {
  if (response.ok) return response;
  recheckSessionOnUnauthorized(response.status);
  const body = await bestEffort("read artifact error", response.json());
  throw new Error(
    typeof body?.error === "string" ? body.error : `Request failed (${response.status})`,
  );
}

export async function fetchArtifactBytes(
  target: ArtifactTarget,
  artifactId: string,
): Promise<Uint8Array> {
  const blob = await fetchArtifactBlob(target, artifactId);
  return new Uint8Array(await blob.arrayBuffer());
}

export function downloadArtifactBytes(name: string, mimeType: string, bytes: Uint8Array): void {
  downloadBlob(name, new Blob([new Uint8Array(bytes)], { type: mimeType }));
}

function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  downloadArtifactUrl(name, url);
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadArtifactUrl(name: string, url: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
}

export async function downloadArtifact(
  target: ArtifactTarget,
  artifactId: string,
  name: string,
): Promise<void> {
  downloadBlob(name, await fetchArtifactBlob(target, artifactId));
}
