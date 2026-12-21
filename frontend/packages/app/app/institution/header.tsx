"use client";

/**
 * The plain top bar of the screens before a space exists (this build has the
 * space off, "Create a space", loading): home link, the title, the theme
 * toggle. Inside a space, these controls and the roles unfold from the role
 * button (role-menu.tsx).
 */

import Link from "next/link";
import { ShieldMark } from "../nav";
import { ThemeToggle } from "../theme-toggle";

export function InstitutionBar() {
  return (
    <nav className="sticky top-0 z-30 border-b border-neutral-800 bg-neutral-950/85 backdrop-blur">
      <div className="mx-auto flex max-w-[96rem] items-center gap-3 px-5 py-3">
        <Link href="/" className="flex items-center gap-2" title="Home">
          <ShieldMark />
        </Link>
        <span className="text-sm font-medium text-neutral-200">Institution</span>
        <span className="flex-1" />
        <ThemeToggle />
      </div>
    </nav>
  );
}
