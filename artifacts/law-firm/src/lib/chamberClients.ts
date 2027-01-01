export interface ChamberClient { id: string; name: string; loginId: string; waiting: boolean; lastLogin: string | null; caseIds: string[] }
export interface ClientsData { code: string | null; clients: ChamberClient[]; cases: Array<{ id: string; label: string }> }
/** The password is sent once, when it is made, and never again. */
export interface NewLogin extends ClientsData { loginId: string; password: string }
export interface ClientShare { clients: Array<{ id: string; name: string }>; updates: Array<{ id: string; message: string; at: string }>; sharedPapers: string[] }

export const clientsUrl = "/api/my-chamber/clients";
export const stamp = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
