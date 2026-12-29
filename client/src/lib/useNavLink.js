import { usePathname } from "next/navigation";

// Detail pages without a navbar link of their own, listed under the link they belong to.
// (/client-portal is the client login's own "RFIs & Projects" link.)
const RELATED_PATHS = {
  "/projects": ["/clients", "/records"],
  "/client-portal": ["/projects", "/clients", "/records"],
};

const isUnder = (pathname, base) => pathname === base || pathname.startsWith(`${base}/`);

/** Marks the navbar link of the open page. `navLink(href)` gives a link's props, with
 * aria-current="page" when it is the open one (styled in globals.css, "Selected page"). */
export function useNavLink() {
  const pathname = usePathname() || "";
  const isCurrent = (href) => [href, ...(RELATED_PATHS[href] || [])].some((base) => isUnder(pathname, base));
  const navLink = (href) => ({ href, "aria-current": isCurrent(href) ? "page" : undefined });
  return { isCurrent, navLink };
}
