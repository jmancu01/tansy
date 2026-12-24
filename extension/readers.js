// Page readers that ship with the extension. An app names one and gets back what it
// reads, so it needs no access to other pages and brings no code of its own.
// `read` runs inside the page: it cannot use anything defined outside its own body.
// Keep it an arrow function: Chrome cannot inject the text of a method.
// It checks the address again, because a tab can move on after it was chosen.
export const READERS = {
  maps: {
    label: 'Read the business open in Google Maps',
    hosts: ['https://www.google.com/*', 'https://www.google.com.ar/*'],
    read: () => {
      if (!/^www\.google\.(com|com\.ar)$/.test(location.hostname) || !location.pathname.startsWith('/maps/place/')) return null;
      const name = document.querySelector('h1')?.innerText.trim();
      if (!name) return null;
      return {
        name,
        website: document.querySelector('a[data-item-id="authority"]')?.href || '',
        phone: document.querySelector('[data-item-id^="phone:tel:"]')?.dataset.itemId.slice(10) || ''
      };
    }
  }
};

// Reads the given tab, or the active one. Null when it is not a page of that reader.
export async function readPage(name, tabId) {
  if (!Object.hasOwn(READERS, name)) throw new Error(`Unknown page reader "${name}"`);
  const { hosts, read } = READERS[name];
  // Chrome matches the address, and only for sites the extension can access.
  // That needs no "tabs" permission and keeps the reader out of every other tab.
  const tabs = await chrome.tabs.query({ url: hosts, ...(tabId == null && { active: true, lastFocusedWindow: true }) });
  const tab = tabId == null ? tabs[0] : tabs.find(t => t.id === tabId);
  if (!tab) return null;
  // Fails only when the tab closed or left for a page Chrome protects.
  const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: read, world: 'ISOLATED' }).catch(() => []);
  return answer?.result ?? null;
}
