// Page readers that ship with the extension. An app names one and gets back what it
// reads, so it needs no access to other pages and brings no code of its own.
// `read` runs inside the page: it cannot use anything defined outside its own body.
// Keep it an arrow function: Chrome cannot inject the text of a method.
// It checks the address again, because a tab can move on after it was chosen.
// Add none for a business: a fix here waits for a store release, and an older Tansy
// refuses an app that asks for a reader it does not have. The app brings that code.
export const READERS = {
  maps: {
    label: 'Read the business open in Google Maps',
    hosts: ['https://www.google.com/*', 'https://www.google.com.ar/*'],
    read: async () => {
      const maps = () => /^www\.google\.(com|com\.ar)$/.test(location.hostname) && location.pathname.startsWith('/maps/');
      // Beside a search, the results are a main region too, with a heading of their own.
      const listing = () => [...document.querySelectorAll('[role="main"][aria-label]')].find(main => !main.querySelector('[role="feed"]'));
      // Maps shows the name first and the website and phone later. The plus code comes with
      // the last of them. A business with no location has none, so it gets two more seconds.
      // After a click on a result the listing shows before the address changes, so what is on
      // the page counts. On a search with nothing open this gives up sooner.
      let place;
      for (let wait = 0, seen = 0; maps() && wait < (place || location.pathname.startsWith('/maps/place/') ? 60 : 25); wait++) {
        place = listing();
        if (place?.querySelector('[data-item-id="oloc"]') && !place.querySelector('[data-item-id="phone:"]')) break;
        if (place?.querySelector('[data-item-id]') && ++seen > 20) break;
        await new Promise(done => setTimeout(done, 100));
      }
      if (!maps() || !place?.querySelector('[data-item-id]')) return null;
      return {
        name: place.getAttribute('aria-label').trim(),
        website: place.querySelector('a[data-item-id="authority"]')?.href || '',
        phone: place.querySelector('[data-item-id^="phone:tel:"]')?.dataset.itemId.slice(10) || ''
      };
    }
  }
};

// Reads the given tab, or the active one. Null when it is not a page of that reader.
export async function readPage(name, tabId) {
  if (!Object.hasOwn(READERS, name)) throw new Error(`Unknown page reader "${name}"`);
  const reader = READERS[name];
  // Chrome matches the address, and only for sites the extension can access.
  // That needs no "tabs" permission and keeps the reader out of every other tab.
  const tabs = await chrome.tabs.query({ url: reader.hosts, ...(tabId == null && { active: true, lastFocusedWindow: true }) });
  const tab = tabId == null ? tabs[0] : tabs.find(t => t.id === tabId);
  if (!tab) return null;
  // Fails only when the tab closed or left for a page Chrome protects.
  const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: reader.read, world: 'ISOLATED' }).catch(() => []);
  return answer?.result ?? null;
}
