/**
 * Whether the institution space is shown. Off unless NEXT_PUBLIC_INSTITUTION=1
 * at build time, so the public site does not list it. Kept apart from the
 * other institution modules so the landing page reads the flag without
 * pulling in the SDK.
 */
export const institutionEnabled = process.env.NEXT_PUBLIC_INSTITUTION === "1";
