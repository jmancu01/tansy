// Page readers that ship with the extension. An app names one and gets back what it
// reads, so it needs no access to other pages and brings no code of its own.
// `read` runs inside the page: it cannot use anything defined outside its own body.
// Keep it an arrow function: Chrome cannot inject the text of a method.
// It checks the address again, because a tab can move on after it was chosen.
const MAPS = ['https://www.google.com/*', 'https://www.google.com.ar/*'];
export const READERS = {
  maps: {
    label: 'Read the business open in Google Maps',
    hosts: MAPS,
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
  },
  'maps-results': {
    label: 'Read the results of a Google Maps search and open them in a background tab',
    hosts: MAPS,
    read: async more => {
      if (!/^www\.google\.(com|com\.ar)$/.test(location.hostname) || !location.pathname.startsWith('/maps/')) return null;
      const feed = document.querySelector('[role="main"] [role="feed"]');
      if (!feed) return null;
      const places = () => {
        const found = new Map();
        for (const link of feed.querySelectorAll('a[href*="/maps/place/"][aria-label]')) {
          const id = /!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(decodeURIComponent(link.href))?.[1];
          // An advertiser can also be one of the results.
          if (id && !found.has(id)) found.set(id, { id, name: link.getAttribute('aria-label').trim() });
        }
        return [...found.values()];
      };
      const before = places().length;
      if (more) {
        feed.scrollTop = feed.scrollHeight;
        for (let wait = 0; wait < 40 && places().length === before; wait++) await new Promise(done => setTimeout(done, 100));
      }
      const now = places();
      return { places: now, more: !more || now.length > before };
    },
    open: openPlaces
  }
};

// Goes through listings in one tab behind the person's own, and closes it. The app gives
// Google's id of each place and never an address, so this opens nothing but listings.
async function openPlaces(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 10 || !ids.every(id => /^0x[0-9a-f]{1,16}:0x[0-9a-f]{1,16}$/i.test(id)))
    throw new Error('"open" takes 1 to 10 ids of places.');
  const { id: tabId } = await chrome.tabs.create({ url: 'about:blank', active: false });
  const found = [];
  try {
    for (const id of ids) {
      const url = 'https://www.google.com/maps/place//data=!4m2!3m1!1s' + id;
      await chrome.tabs.update(tabId, { url });
      found.push(await listingIn(tabId, id));
    }
  } finally {
    await chrome.tabs.remove(tabId).catch(() => {});
  }
  return found;
}

async function listingIn(tabId, id) {
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(done => setTimeout(done, 100))) {
    // The tab still shows the page before, or nothing yet.
    const here = await inject(tabId, id => decodeURIComponent(location.href).toLowerCase().includes('!1s' + id.toLowerCase()), [id]);
    if (here) return inject(tabId, READERS.maps.read);
    if (!await chrome.tabs.get(tabId).catch(() => null)) return null;
  }
  return null;
}

// Fails only when the tab closed or left for a page Chrome protects.
const inject = async (tabId, func, args) => {
  const [answer] = await chrome.scripting.executeScript({ target: { tabId }, func, world: 'ISOLATED', ...(args && { args }) }).catch(() => []);
  return answer?.result ?? null;
};

// Reads the given tab, or the active one. Null when it is not a page of that reader.
export async function readPage(name, tabId, { more, open } = {}) {
  if (!Object.hasOwn(READERS, name)) throw new Error(`Unknown page reader "${name}"`);
  const reader = READERS[name];
  if (open !== undefined && reader.open) return reader.open(open);
  // Chrome matches the address, and only for sites the extension can access.
  // That needs no "tabs" permission and keeps the reader out of every other tab.
  const tabs = await chrome.tabs.query({ url: reader.hosts, ...(tabId == null && { active: true, lastFocusedWindow: true }) });
  const tab = tabId == null ? tabs[0] : tabs.find(t => t.id === tabId);
  if (!tab) return null;
  return inject(tab.id, reader.read, reader.open && [more === true]);
}
