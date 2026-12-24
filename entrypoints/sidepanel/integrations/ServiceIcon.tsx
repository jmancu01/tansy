import { useState } from "react";
import { pageIcon } from "../Chat";

export function ServiceIcon({
  origin,
  name,
}: {
  origin: string;
  name: string;
}) {
  const [missing, setMissing] = useState(false);
  const site = new URL(origin);
  // Ask Chrome for a cached favicon without making a request to the provider.
  if (site.hostname.startsWith("api.")) site.hostname = site.hostname.slice(4);
  return (
    <span className="ico" aria-hidden="true">
      {missing ? (
        <span className="service-letter">{name.slice(0, 1).toUpperCase()}</span>
      ) : (
        <img
          width="20"
          height="20"
          alt=""
          src={pageIcon(site.href)}
          onError={() => setMissing(true)}
        />
      )}
    </span>
  );
}
