import { DDB_EXPORT_SCHEMA } from "../core/party";

const TRANSFER = "life-manager/butler-transfer@1";

export interface CampaignSnapshot {
  schema: typeof DDB_EXPORT_SCHEMA;
  campaign: { id: number; name: string };
  fetchedAt: string;
  characters: unknown[];
}

/** Retain only the sheet bundle needed by Life Manager. */
export function campaignSnapshot(input: unknown): CampaignSnapshot | null {
  if (!input || typeof input !== "object") return null;
  const data = input as Partial<CampaignSnapshot> & { single?: boolean };
  const id = data.campaign?.id;
  if (data.schema !== DDB_EXPORT_SCHEMA || data.single || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 ||
      typeof data.fetchedAt !== "string" || !Number.isFinite(Date.parse(data.fetchedAt)) ||
      !Array.isArray(data.characters) || !data.characters.length) return null;
  return {
    schema: DDB_EXPORT_SCHEMA,
    campaign: { id, name: typeof data.campaign?.name === "string" ? data.campaign.name : "" },
    fetchedAt: data.fetchedAt,
    characters: data.characters,
  };
}

export function sendCampaignToLifeManager(snapshot: CampaignSnapshot, signal: AbortSignal): Promise<void> {
  return exchangeWithLifeManager({ mode: "campaign", snapshot }, signal);
}

export function receiveEncounterFromLifeManager(preview: (json: string) => Promise<void>, signal: AbortSignal): Promise<void> {
  return exchangeWithLifeManager({ mode: "encounter", preview }, signal);
}

type Handoff = { mode: "campaign"; snapshot: CampaignSnapshot } | { mode: "encounter"; preview: (json: string) => Promise<void> };

function exchangeWithLifeManager(handoff: Handoff, signal: AbortSignal): Promise<void> {
  const sceneChanged = "The active scene changed. Open the handoff again in the intended scene.";
  if (signal.aborted) return Promise.reject(new Error(sceneChanged));
  const transferId = crypto.randomUUID();
  const destination = new URL("/dnd-side-app/butler-transfer.html", location.origin);
  destination.hash = new URLSearchParams({ transfer: transferId, mode: handoff.mode }).toString();
  const receiver = window.open(destination.href, "_blank");
  if (!receiver) return Promise.reject(new Error("The browser blocked the Life Manager popup. Allow popups or use the JSON file option."));

  return new Promise((resolve, reject) => {
    let exchanged = false;
    let finished = false;
    const send = (phase: string, extra?: { bundle?: CampaignSnapshot; reason?: string }) =>
      receiver.postMessage({ type: TRANSFER, transferId, phase, ...extra }, destination.origin);
    const finish = (error?: string, close = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", cancel);
      if (close) receiver.close();
      if (error) reject(new Error(error));
      else resolve();
    };
    const cancel = () => finish(sceneChanged, true);
    const receive = ({ origin, source, data }: MessageEvent) => {
      if (origin !== destination.origin || source !== receiver || data?.type !== TRANSFER || data.transferId !== transferId) return;
      if (data.phase === "rejected") {
        finish(typeof data.reason === "string" ? data.reason : "Life Manager could not complete the handoff.");
      } else if (handoff.mode === "campaign" && data.phase === "ready" && !exchanged) {
        exchanged = true;
        send("export", { bundle: handoff.snapshot });
      } else if (handoff.mode === "campaign" && data.phase === "accepted" && exchanged) {
        finish();
      } else if (handoff.mode === "encounter" && data.phase === "encounter" && typeof data.json === "string" && !exchanged) {
        exchanged = true;
        void handoff.preview(data.json).then(() => {
          if (finished) return;
          send("accepted");
          finish();
        }).catch((error: unknown) => {
          if (finished) return;
          const reason = error instanceof Error ? error.message : "Butler could not preview the encounter.";
          send("rejected", { reason });
          finish(reason);
        });
      }
    };
    const timeout = window.setTimeout(() => finish("The handoff timed out. Check that Life Manager is open or use the JSON file option.", true), 12_000);
    window.addEventListener("message", receive);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export function downloadCampaignSnapshot(snapshot: CampaignSnapshot): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `ddb-campaign-${snapshot.campaign.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type ButlerUpdate = { kind: "campaign" | "result"; data: unknown; campaign?: CampaignSnapshot };

export function linkLifeManager(options: {
  status: (state: "connecting" | "linked" | "closed", message?: string) => void;
  update: () => ButlerUpdate | undefined;
  encounter: (json: string) => Promise<void>;
}): () => void {
  const transferId = crypto.randomUUID();
  const destination = new URL("/dnd-side-app/butler-transfer.html", location.origin);
  destination.hash = new URLSearchParams({ transfer: transferId, mode: "link" }).toString();
  const receiver = window.open(destination.href, "_blank", "popup,width=480,height=260");
  if (!receiver) {
    options.status("closed", "Allow popups to link Life Manager, or use the manual transfer.");
    return () => {};
  }
  let linked = false;
  let closed = false;
  const send = (phase: string, extra?: object) =>
    receiver.postMessage({ type: TRANSFER, transferId, phase, ...extra }, destination.origin);
  const announceFocus = () => {
    if (linked && document.visibilityState === "visible") send("active");
  };
  const finish = (message?: string) => {
    if (closed) return;
    closed = true;
    window.clearTimeout(timeout);
    window.clearInterval(poll);
    window.removeEventListener("message", receive);
    window.removeEventListener("focus", announceFocus);
    window.removeEventListener("pagehide", disconnect);
    document.removeEventListener("visibilitychange", announceFocus);
    if (linked) send("unlink");
    receiver.close();
    options.status("closed", message);
  };
  const disconnect = () => finish();
  const receive = ({ origin, source, data }: MessageEvent) => {
    if (origin !== destination.origin || source !== receiver || data?.type !== TRANSFER || data.transferId !== transferId) return;
    if (data.phase === "linked") {
      linked = true;
      window.clearTimeout(timeout);
      options.status("linked");
    } else if (data.phase === "unlinked" || data.phase === "rejected") {
      finish(typeof data.reason === "string" ? data.reason : undefined);
    } else if (linked && data.phase === "request") {
      const payload = options.update();
      if (payload) send("handoff", { payload });
    } else if (linked && data.phase === "encounter" && typeof data.json === "string") {
      void options.encounter(data.json).catch((error: unknown) => {
        if (!closed) options.status("linked", error instanceof Error ? error.message : "Could not preview the encounter.");
      });
    } else if (linked && data.phase === "problem" && typeof data.reason === "string") {
      options.status("linked", data.reason);
    }
  };
  const timeout = window.setTimeout(() => finish("Life Manager did not respond. Open one Life Manager tab and try again."), 12_000);
  const poll = window.setInterval(() => {
    if (receiver.closed) finish("The sync window closed. Link Life Manager to resume.");
  }, 1500);
  window.addEventListener("message", receive);
  window.addEventListener("focus", announceFocus);
  window.addEventListener("pagehide", disconnect);
  document.addEventListener("visibilitychange", announceFocus);
  options.status("connecting");
  return disconnect;
}
