// The site whose links open a business's app in Tansy, from TANSY_SITE.
export const site = process.env.TANSY_SITE ?? "";
if (
  site &&
  (!/^(https:\/\/|http:\/\/localhost:)/.test(site) ||
    new URL(site).origin !== site)
)
  throw Error("TANSY_SITE must be an origin, such as https://example.com.");
