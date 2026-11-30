import { afterEach, describe, expect, it, vi } from "vitest";
import { campaignSnapshot, sendCampaignToLifeManager } from "../src/extension/lifeManagerTransfer";

const origin = "https://pages.example";
const exportBundle = {
  schema: "owlbear-butler/ddb-export@1",
  campaign: { id: 42, name: "Test campaign" },
  fetchedAt: "2026-11-30T10:00:00Z",
  characters: [{ id: 1, name: "First" }],
  partyInventory: { currency: { gp: 300 } },
};

afterEach(() => vi.unstubAllGlobals());

function sender(popupAllowed: boolean) {
  const messages = new EventTarget();
  const popup = { postMessage: vi.fn(), close: vi.fn() };
  const open = vi.fn((_url: string) => popupAllowed ? popup : null);
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("crypto", { randomUUID: () => "4a9254e2-da41-4630-a47d-5bf8fbfb4646" });
  vi.stubGlobal("window", Object.assign(messages, { open, setTimeout }));
  const reply = (from: string, source: unknown, phase: string, id?: string) => {
    const target = new URL(open.mock.calls[0]![0]);
    const transferId = id ?? new URLSearchParams(target.hash.slice(1)).get("transfer");
    // A browser MessageEvent enforces WindowProxy for source. The event target here uses doubles.
    const event = Object.assign(new Event("message"), { data: { type: "life-manager/butler-transfer@1", transferId, phase }, origin: from, source });
    messages.dispatchEvent(event);
  };
  return { popup, reply };
}

describe("Life Manager campaign handoff", () => {
  it("accepts dated campaign exports and omits shared inventory", () => {
    expect(campaignSnapshot(exportBundle)).toEqual({
      schema: exportBundle.schema, campaign: exportBundle.campaign, fetchedAt: exportBundle.fetchedAt, characters: exportBundle.characters,
    });
    expect(campaignSnapshot({ ...exportBundle, single: true })).toBeNull();
    expect(campaignSnapshot({ ...exportBundle, fetchedAt: "missing" })).toBeNull();
  });

  it("sends only to the paired window and origin, once per transfer", async () => {
    const { popup, reply } = sender(true);
    const snapshot = campaignSnapshot(exportBundle)!;
    const sent = sendCampaignToLifeManager(snapshot, new AbortController().signal);
    reply("https://other.example", popup, "ready");
    reply(origin, {}, "ready");
    reply(origin, popup, "ready", "unsolicited");
    expect(popup.postMessage).not.toHaveBeenCalled();
    reply(origin, popup, "ready");
    reply(origin, popup, "ready");
    expect(popup.postMessage).toHaveBeenCalledOnce();
    expect(popup.postMessage).toHaveBeenCalledWith(expect.objectContaining({ phase: "export", bundle: snapshot }), origin);
    reply(origin, popup, "accepted");
    await expect(sent).resolves.toBeUndefined();
  });

  it("offers the file fallback when the browser blocks the popup", async () => {
    sender(false);
    await expect(sendCampaignToLifeManager(campaignSnapshot(exportBundle)!, new AbortController().signal)).rejects.toThrow("blocked the Life Manager popup");
  });
});
