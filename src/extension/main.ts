/**
 * Encounter Butler popover.
 *  GM: tabs — Tracker, Players (party members' key stats), Add Creatures, Add Party Members (incl. D&D Beyond sync), Combat.
 *  Player: their own units (cards to roll from) and the roll log.
 */
import "./devlog";
import OBR from "@owlbear-rodeo/sdk";
import { refreshCombat, renderCombatTab, resetCombatTab } from "./combatTab";
import { refreshDmTab, renderDmTab, resetDmTab } from "./dmTab";
import { h, rerender, setRerender, store, ui, type Child } from "./dom";
import { capturedLifeManagerResult, previewLinkedEncounter, renderLifeManagerPanel, resetLifeManagerPanel } from "./lifeManagerPanel";
import { renderPackageTab, resetPackageTab } from "./packageTab";
import { latestCampaignSnapshot, renderPartyTab, resetPartyTab } from "./partyTab";
import { linkLifeManager } from "./lifeManagerTransfer";
import { refreshPlayersTab, renderPlayersTab, resetPlayersTab } from "./playersTab";
import { initPlayerItems, renderPlayerView } from "./playerView";
import { createRoster } from "./roster";
import { refreshPartyPanel, resetPartyPanel } from "./partyPanel";
import { refreshTracker, renderTrackerTab, resetTrackerTab } from "./trackerTab";
import { initRoomSettings, onRoomSettings } from "./roomSettings";
import { initVisionPanel } from "./visionPanel";

type Tab = "tracker" | "players" | "creatures" | "party" | "combat" | "dm";
const TABS: [Tab, string][] = [["tracker", "Tracker"], ["players", "Players"], ["creatures", "Add Creatures"], ["party", "Add Party"], ["combat", "Combat"], ["dm", "DM Tools"]];
const savedTab = store.get("butler.tab");
let tab: Tab = TABS.some(([t]) => t === savedTab) ? savedTab as Tab : "tracker";
let sceneReady = true;
let packageOpen = false;
let role: "GM" | "PLAYER" | null = null;
let playerPending = false;
let stopLifeManagerLink: (() => void) | undefined;
let lifeManagerLink: "closed" | "connecting" | "linked" = "closed";
let lifeManagerLinkNotice = "";
document.addEventListener("focusout", () => { if (playerPending) { playerPending = false; setTimeout(render, 0); } });

const creatures = createRoster("creature");
const app = document.getElementById("app")!;

function renderCreaturesTab(): Child[] {
  return [
    ...(role === "GM" && sceneReady ? [renderLifeManagerPanel()] : []),
    ...creatures.render(),
    h("details", { className: "panel", open: packageOpen, ontoggle: (e: Event) => { packageOpen = (e.target as HTMLDetailsElement).open; } },
      h("summary", {}, "Prepared encounter (map + positioned creatures in one file)"),
      packageOpen ? h("div", { className: "stack", style: "margin-top:8px" }, ...renderPackageTab()) : null),
  ];
}

function beginLifeManagerLink() {
  if (role !== "GM" || !sceneReady || lifeManagerLink !== "closed") return;
  stopLifeManagerLink = linkLifeManager({
    status(state, message) {
      lifeManagerLink = state;
      lifeManagerLinkNotice = message ?? "";
      rerender();
    },
    update() {
      if (role !== "GM" || !sceneReady) return;
      const campaign = latestCampaignSnapshot();
      const result = capturedLifeManagerResult();
      if (result) return {
        kind: "result",
        data: result.json,
        campaign: campaign && Date.parse(campaign.fetchedAt) > result.at ? campaign : undefined,
      };
      if (campaign) return { kind: "campaign", data: campaign };
    },
    async encounter(json) {
      if (role !== "GM" || !sceneReady) return;
      if (await previewLinkedEncounter(json)) {
        tab = "creatures";
        store.set("butler.tab", tab);
        rerender();
      }
    },
  });
}

function renderLifeManagerLink(): Child {
  if (lifeManagerLink === "closed" && tab !== "creatures" && tab !== "party") return null;
  return h("div", { className: "panel row between" },
    h("span", { className: "small", role: "status" }, lifeManagerLinkNotice || (lifeManagerLink === "linked" ? "Life Manager linked · sync on tab switch" : lifeManagerLink === "connecting" ? "Linking to Life Manager…" : "Sync when switching apps")),
    lifeManagerLink === "closed"
      ? h("button", { className: "small secondary", onclick: beginLifeManagerLink }, "Link Life Manager")
      : h("button", { className: "small secondary", onclick: () => stopLifeManagerLink?.() }, "Disconnect"));
}

function render() {
  const scrollY = app.parentElement ? window.scrollY : 0;
  const focused = document.activeElement as HTMLElement | null;
  if (role === "PLAYER") {
    // Don't wipe a box the player is typing in (HP, initiative); render when it loses focus.
    if (focused && focused.closest("#app") && /^(INPUT|SELECT|TEXTAREA)$/.test(focused.tagName) && (focused as HTMLInputElement).type !== "checkbox") { playerPending = true; return; }
    const nodes: Child[] = [];
    if (!sceneReady) nodes.push(h("div", { className: "panel warn" }, "Waiting for the GM to open a scene."));
    else nodes.push(...renderPlayerView());
    app.replaceChildren(...nodes.filter((n): n is Node | string => !!n));
    window.scrollTo(0, scrollY);
    return;
  }
  const nodes: Child[] = [
    h("nav", { className: "tabs" }, ...TABS.map(([t, label]) =>
      h("button", { className: t === tab ? "on" : "", onclick: () => { tab = t; store.set("butler.tab", t); ui.error = ""; if (t === "combat") refreshCombat(true); if (t === "tracker") refreshTracker(true); if (t === "players") refreshPlayersTab(true); if (t === "dm") refreshDmTab(true); rerender(); } }, label))),
  ];
  if (!sceneReady) nodes.push(h("div", { className: "panel warn" }, "Open a scene in Owlbear — this panel updates when it's ready."));
  if (role === "GM" && sceneReady) nodes.push(renderLifeManagerLink());
  if (ui.error) nodes.push(h("div", { className: "panel bad" }, ui.error, " ", h("button", { className: "icon", onclick: () => { ui.error = ""; rerender(); } }, "✕")));
  nodes.push(...(tab === "tracker" ? renderTrackerTab() : tab === "players" ? renderPlayersTab() : tab === "creatures" ? renderCreaturesTab() : tab === "party" ? renderPartyTab() : tab === "dm" ? renderDmTab() : renderCombatTab()));
  app.replaceChildren(...nodes.filter((n): n is Node | string => !!n));
  window.scrollTo(0, scrollY);
  if (focused && focused !== document.body && focused.isConnected && document.activeElement !== focused) focused.focus();
}
setRerender(render);

if (OBR.isAvailable) {
  OBR.onReady(async () => {
    await initRoomSettings();
    onRoomSettings(() => render());
    role = await OBR.player.getRole();
    OBR.player.onChange((p) => {
      if (p.role === role) return;
      role = p.role;
      if (role !== "GM") stopLifeManagerLink?.();
      if (role === "PLAYER" && sceneReady) void initPlayerItems(() => render()).then(render);
      render();
    });
    // Subscribe first, so a scene that becomes ready while we're still starting up isn't missed.
    OBR.scene.onReadyChange((r) => {
      sceneReady = r;
      if (!r) { stopLifeManagerLink?.(); resetLifeManagerPanel(); resetPackageTab(); resetPartyTab(); resetCombatTab(); resetTrackerTab(); resetPartyPanel(); resetPlayersTab(); resetDmTab(); }
      else if (role === "PLAYER") void initPlayerItems(() => render()).then(render);
      else if (tab === "tracker") refreshTracker(true);
      else if (tab === "combat") refreshCombat(true);
      else if (tab === "players") refreshPlayersTab(true);
      else if (tab === "dm") refreshDmTab(true);
      if (r) void initVisionPanel(() => render()).then(render);
      render();
    });
    sceneReady = await OBR.scene.isReady();
    if (role === "PLAYER" && sceneReady) await initPlayerItems(() => render());
    if (sceneReady) await initVisionPanel(() => render());
    render();
    // Combat tab follows the scene live (tokens added, removed, initiative changed…)
    OBR.scene.items.onChange(() => { if (role !== "GM") return; if (tab === "combat") refreshCombat(); if (tab === "tracker") refreshTracker(); if (tab === "party") void refreshPartyPanel(); if (tab === "players") refreshPlayersTab(); if (tab === "dm") refreshDmTab(); });
    OBR.scene.onMetadataChange(() => { if (tab === "tracker") refreshTracker(); if (tab === "dm") refreshDmTab(); });
  });
} else {
  app.append(h("div", { className: "panel" }, "This page is an Owlbear Rodeo extension. Add ", h("code", {}, new URL("manifest.json", location.href).toString()),
    " in Owlbear → Profile → Extensions → Add Custom Extension."));
}
