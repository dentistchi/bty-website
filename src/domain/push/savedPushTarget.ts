/** A notification locates a saved item inside the authenticated owner's list. */
export type SavedCaptureFocus = { captureId: string; occurrence: number };

export function parseSavedCaptureFromSearch(search: string): { captureId: string } | null {
  const params = new URLSearchParams(search);
  const captureId = params.get("capture");
  if (params.get("tab") !== "today" || params.get("view") !== "saved"
    || !captureId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(captureId)) return null;
  return { captureId: captureId.toLowerCase() };
}
