// What `tk.why` says for the code of a failed call, in English. An app in another language brings its own
// sentences in "errors" of its header. sdk.js holds the same list, since it runs alone inside web pages.
export const ERRORS = {
  ACCESS_DENIED: 'Your account does not have access to this.',
  AUTH_EXPIRED: 'Your sign-in ended. Sign in to the service again, then try once more.',
  SITE_CLOSED: 'Open the site in a tab, sign in there, then try again.',
  NO_PAGE: 'Open a page this app works on, then try again.',
  OFFLINE: 'You are offline. Check your connection, then try again.',
  PROVIDER_FAILURE: 'The service did not answer. Wait a moment, then try again.',
  WRITE_UNKNOWN: 'It is not clear whether this was saved. Check before you try again.',
  DECLINED: 'You declined this request.',
  PANEL_CLOSED: 'Open the Tansy panel to approve this, then try again.',
  START: 'This app could not start.',
  OTHER: 'Something went wrong. Try again.',
};
