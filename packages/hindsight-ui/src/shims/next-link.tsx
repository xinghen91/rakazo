/** `next/link` over React Router, so the ported components keep their call sites. */
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { Link as RouterLink } from "react-router-dom";
import { toMemoryHref } from "./next-navigation.js";

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  children: ReactNode;
};

export function Link({ href, children, ...rest }: LinkProps) {
  return (
    <RouterLink to={toMemoryHref(href)} {...rest}>
      {children}
    </RouterLink>
  );
}

export default Link;
