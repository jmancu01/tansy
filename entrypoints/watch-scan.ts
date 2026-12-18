import { install } from "../page/watch";

// Registered for one reload while the agent scans a site, so the requests the
// page makes as it starts are part of the report.
export default defineUnlistedScript(() => install().start());
