import { LI_MATCH, LI_PROFILE_MATCH, LI_PROFILE_URL } from "./shared";

// linkedin.com/in/me/ redirects a signed-in user to their own profile.

const mostRecent = (tabs: Browser.tabs.Tab[]) => tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];

/** Switch to an open LinkedIn profile tab (without reloading it), or open the user's profile. */
export async function goToProfile() {
  const tab = mostRecent(await browser.tabs.query({ url: LI_PROFILE_MATCH }));
  if (tab?.id == null) return browser.tabs.create({ url: LI_PROFILE_URL });
  await browser.tabs.update(tab.id, { active: true });
  if (tab.windowId != null) await browser.windows.update(tab.windowId, { focused: true });
}

/** Show the user's profile fresh (after an upload): reload their most recent LinkedIn tab there, or open it. */
export async function openProfile() {
  const tab = mostRecent(await browser.tabs.query({ url: LI_MATCH }));
  if (tab?.id != null) await browser.tabs.update(tab.id, { active: true, url: LI_PROFILE_URL });
  else await browser.tabs.create({ url: LI_PROFILE_URL });
}
