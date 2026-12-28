/** Launch switch, set at build time by LAUNCH_MODE. "proxy_hub" shows only Proxy Hub; "full" brings everything back. */
export const PROXY_ONLY = import.meta.env.VITE_LAUNCH_MODE !== "full";
