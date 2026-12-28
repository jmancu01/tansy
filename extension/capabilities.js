import { READERS } from './readers.js';

// What a tool can ask for. Each key is a chrome.* namespace or a special power.
export const CAPABILITIES = {
  // <full> The linked runtime leaves these out: see extension/trim.ts.
  tabs: 'See, open, close and screenshot tabs',
  windows: 'Manage browser windows',
  tabGroups: 'Manage tab groups',
  bookmarks: 'Read and change bookmarks',
  history: 'Read and change browsing history',
  notifications: 'Show desktop notifications',
  alarms: 'Run on a schedule',
  contextMenus: 'Add right-click menu items',
  commands: 'React to keyboard shortcuts (Alt+Shift+1 to 4)',
  omnibox: 'React to "tansy ..." typed in the address bar',
  declarativeNetRequest: 'Block, redirect or modify network requests',
  webRequest: 'Watch network requests',
  webNavigation: 'Watch page navigation',
  sessions: 'Restore recently closed tabs',
  topSites: 'See your most visited sites',
  readingList: 'Read and change the reading list',
  tts: 'Speak text aloud',
  idle: 'Know when you are away',
  power: 'Keep the computer awake',
  search: 'Run searches',
  system: 'Read CPU, memory and display info',
  network: 'Send and receive data from any website',
  ai: 'Call your AI provider (may cost money)',
  pages: 'Read and change pages'
  // </full>
};

// An approved integration action is a capability too: "api:<integration>:<operation>".
// Running an app asks for it once, like any other capability. What the user reads
// about it comes from the integration: shared/integrations/describe.ts.
const ACTION = /^api:([a-zA-Z_][\w.-]*):([a-zA-Z_][\w.-]*)$/;
export const actionCapability = (integration, operation) => `api:${integration}:${operation}`;

// So is a packaged page reader: "read:<reader>". It stays out of CAPABILITIES, whose
// keys open chrome.* namespaces.
export const readerCapability = reader => `read:${reader}`;
const READ = Object.fromEntries(Object.entries(READERS).map(([reader, { label }]) => [readerCapability(reader), label]));

// Chrome access that Tansy no longer asks for. An app saved with it still opens in the
// library, so people can find it and have it changed. It cannot run or be saved again.
const RETIRED = [
  // <full>
  'cookies', 'downloads'
  // </full>
];
export function checkRetired(capabilities) {
  const gone = capabilities.filter(name => RETIRED.includes(name));
  if (gone.length) throw new Error(`Tansy no longer has access to ${gone.join(' or ')}. Ask in chat for a version of this app that does not need it.`);
}

export const isCapability = name => Object.hasOwn(CAPABILITIES, name) || RETIRED.includes(name) || Object.hasOwn(READ, name) || ACTION.test(name);
export const describeCapability = name => CAPABILITIES[name] ?? READ[name];

export const EVENTS = [
  // <full>
  'tabs.onCreated', 'tabs.onUpdated', 'tabs.onActivated', 'tabs.onRemoved', 'windows.onFocusChanged',
  'tabGroups.onUpdated', 'bookmarks.onCreated', 'bookmarks.onRemoved', 'history.onVisited',
  'idle.onStateChanged',
  'webNavigation.onCompleted', 'webRequest.onCompleted', 'readingList.onEntryAdded'
  // </full>
];
