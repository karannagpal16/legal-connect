import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { PROXY_ONLY } from "@/lib/launch";
import { workspaceRequest } from "@/lib/workspace";

export type LetterStyle = "centre" | "side" | "band";
export interface ChamberIdentity {
  firmName: string; advocateName: string; designation: string; tagline: string; enrolment: string;
  email: string; phone: string; website: string; addresses: string[];
  primary: string; accent: string; style: LetterStyle; logo: string | null; logoHasName: boolean;
}
interface Answer { identity: ChamberIdentity | null; suggested?: Partial<ChamberIdentity> }

export const blankIdentity: ChamberIdentity = {
  firmName: "", advocateName: "", designation: "Advocate", tagline: "", enrolment: "", email: "", phone: "", website: "",
  addresses: [""], primary: "#172133", accent: "#b18938", style: "centre", logo: null, logoHasName: false,
};
export const identityUrl = "/api/my-chamber/identity";

export function useChamberIdentity() {
  const { session } = useAuth();
  const queryKey = ["chamber-identity", session?.user.id];
  const query = useQuery({
    queryKey,
    queryFn: () => workspaceRequest<Answer>(identityUrl, session?.token),
    enabled: !PROXY_ONLY && session?.user.role === "advocate",
    staleTime: 300_000,
  });
  return { ...query, queryKey, identity: query.data?.identity ?? null };
}

type Rgb = [number, number, number];
export const toRgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
export const toHex = (rgb: number[]) => `#${rgb.map((part) => Math.round(Math.max(0, Math.min(255, part))).toString(16).padStart(2, "0")).join("")}`;
const mix = (from: Rgb, to: number, amount: number) => from.map((part) => part + (to - part) * amount) as Rgb;
const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((part) => (part / 255 <= 0.03928 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: Rgb, b: Rgb) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

/** Moves a colour towards black (0) or white (255) until it can be read against the other one. */
export function readable(hex: string, against: string, towards: 0 | 255, ratio: number) {
  const other = toRgb(against);
  for (let amount = 0; amount <= 1; amount += 0.05) {
    const next = mix(toRgb(hex), towards, amount);
    if (contrast(next, other) >= ratio) return toHex(next);
  }
  return towards ? "#ffffff" : "#000000";
}

/** Colours safe to use as they are, whatever the card looked like. */
export function safeColours({ primary, accent }: Pick<ChamberIdentity, "primary" | "accent">) {
  const deep = readable(primary, "#ffffff", 0, 7);
  return { deep, onDeep: readable(accent, deep, 255, 4.5), onWhite: readable(accent, "#ffffff", 0, 4.5) };
}

function toHsl(hex: string) {
  const [r, g, b] = toRgb(hex).map((part) => part / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 2, spread = max - min;
  const saturation = spread ? spread / (1 - Math.abs(2 * light - 1)) : 0;
  const hue = !spread ? 0 : max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
  return `${Math.round(hue * 60)} ${Math.round(saturation * 100)}% ${Math.round(light * 100)}%`;
}

/** Dresses the whole advocate portal in the chamber's colours, and undresses it on sign-out. */
export function useChamberTheme(identity: ChamberIdentity | null) {
  const primary = identity?.primary, accent = identity?.accent;
  useEffect(() => {
    if (!primary || !accent) return;
    const root = document.documentElement;
    const { deep, onDeep, onWhite } = safeColours({ primary, accent });
    const variables: Record<string, string> = {
      "--primary": toHsl(deep), "--ring": toHsl(onWhite), "--accent": toHsl(onWhite), "--lc-navy": deep, "--lc-gold": onWhite, "--lc-gold-dark": onWhite,
      "--chamber-deep": deep, "--chamber-on-deep": onDeep,
    };
    for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
    root.dataset.chamber = "on";
    return () => {
      for (const name of Object.keys(variables)) root.style.removeProperty(name);
      delete root.dataset.chamber;
    };
  }, [primary, accent]);
}
