// Shared between the background, side panel and welcome page (auto-imported by WXT).

export const LI_MATCH = "*://*.linkedin.com/*";
export const LI_PROFILE_URL = "https://www.linkedin.com/in/me/";

/** Progress of the most recent swap, mirrored to storage.session as `liSwap`. */
export type SwapProgress = {
  at: number;
  /** HTTP status of LinkedIn's upload PUT carrying our bytes. */
  putStatus?: number;
  /** HTTP status of the save that publishes it. */
  saveStatus?: number;
};

/** The file chosen in the side panel, mirrored to storage.session as `liPicked` (drives the setup guide). */
export type PickedFile = { name: string; label: string; ok: boolean };

/** Port name the side panel opens to the background, so others can tell it's open (`liPanelOpen`). */
export const PANEL_PORT = "sidepanel";

/** URL pattern of LinkedIn profile pages. */
export const LI_PROFILE_MATCH = "*://*.linkedin.com/in/*";

/** File waiting to be used for the next upload, mirrored to storage.session as `liPending`. */
export type Pending = { b64: string; ct: string; name: string };
