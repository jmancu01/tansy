import { install } from "../page/watch";

// Tansy registers this file in the page world of a site whose integration
// signs in with a value the page keeps in memory.
export default defineUnlistedScript(() => void install());
