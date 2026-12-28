import { useEffect, useState } from "react";
import { find, iconOf } from "../../../shared/linked";
import { pageIcon } from "../Chat";

// A service that came with an app opened from a link wears that app's icon. Its
// address is the server that delivers the apps of every business, and Chrome
// may have any of their sign-in pages cached for it.
export function ServiceIcon({
  origin,
  name,
  app,
}: {
  origin: string;
  name: string;
  app?: string;
}) {
  const [missing, setMissing] = useState(false);
  const [icon, setIcon] = useState("");
  useEffect(() => {
    setMissing(false);
    if (!app) {
      // Ask Chrome for a cached favicon without making a request to the provider.
      const site = new URL(origin);
      if (site.hostname.startsWith("api."))
        site.hostname = site.hostname.slice(4);
      return setIcon(pageIcon(site.href));
    }
    let current = true;
    setIcon("");
    find(app)
      .then((linked) => {
        if (!current) return;
        if (linked) setIcon(iconOf(linked.app));
        else setMissing(true);
      })
      .catch(() => current && setMissing(true));
    return () => {
      current = false;
    };
  }, [app, origin]);
  return (
    <span className="ico" aria-hidden="true">
      {missing ? (
        <span className="service-letter">{name.slice(0, 1).toUpperCase()}</span>
      ) : (
        icon && (
          <img
            width="20"
            height="20"
            alt=""
            src={icon}
            onError={() => setMissing(true)}
          />
        )
      )}
    </span>
  );
}
