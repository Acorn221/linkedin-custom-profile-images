import { LI_MATCH, LI_PROFILE_URL } from "./shared";

/** Bring the user's most recent LinkedIn tab to their profile (reloading it), or open one. */
export async function openProfile() {
  const tabs = await browser.tabs.query({ url: LI_MATCH });
  const tab = tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  if (tab?.id != null) await browser.tabs.update(tab.id, { active: true, url: LI_PROFILE_URL });
  else await browser.tabs.create({ url: LI_PROFILE_URL });
}
