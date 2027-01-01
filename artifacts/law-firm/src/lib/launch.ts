/** Launch switch, set at build time by LAUNCH_MODE. "proxy_hub" shows Mera Chamber and Proxy Hub to advocates, with LawBot, client and intern areas held back; "full" brings everything back. */
export const PROXY_ONLY = import.meta.env.VITE_LAUNCH_MODE !== "full";
