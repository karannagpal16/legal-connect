import { useEffect } from "react";
import { safeColours, type ChamberIdentity } from "@/lib/chamberIdentity";

export type FirmLook = Pick<ChamberIdentity, "firmName" | "logo" | "logoHasName" | "primary" | "accent">;
const KEY = "lc-firm-look";

/** The sign-in page greets a returning advocate with their own firm. Only the name, logo and colours are kept, on this device. */
export function rememberedFirm(): FirmLook | null {
  try { return JSON.parse(localStorage.getItem(KEY) || "null") as FirmLook | null; } catch { return null; }
}
export function rememberFirm(look: FirmLook | null) {
  try {
    if (!look) return localStorage.removeItem(KEY);
    const { firmName, logo, logoHasName, primary, accent } = look;
    localStorage.setItem(KEY, JSON.stringify({ firmName, logo, logoHasName, primary, accent }));
  } catch { /* Storage is full or off: the page simply shows Legal Connect. */ }
}

const initials = (name: string) => name.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0].toUpperCase()).join("") || "M";

async function drawIcon(look: FirmLook, size: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const pen = canvas.getContext("2d");
  if (!pen) return null;
  const { deep, onDeep } = safeColours(look);
  // A logo that includes the firm's name is too wide to read at this size, so the initials are used.
  if (look.logo && !look.logoHasName) {
    const image = new Image();
    image.src = look.logo;
    await image.decode();
    const scale = Math.min((size * 0.76) / image.width, (size * 0.76) / image.height);
    pen.fillStyle = "#ffffff";
    pen.fillRect(0, 0, size, size);
    pen.drawImage(image, (size - image.width * scale) / 2, (size - image.height * scale) / 2, image.width * scale, image.height * scale);
  } else {
    pen.fillStyle = deep;
    pen.fillRect(0, 0, size, size);
    pen.fillStyle = onDeep;
    pen.font = `700 ${size * 0.44}px Georgia, serif`;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillText(initials(look.firmName), size / 2, size * 0.53);
  }
  return canvas.toDataURL("image/png");
}

/** Puts the firm's name and icon on the browser tab, and on the phone's home screen if the page is added there. */
export function useOwnApp(look: FirmLook | null | undefined, startPath: string) {
  const key = look ? JSON.stringify([look.firmName, look.logo, look.logoHasName, look.primary, look.accent]) : "";
  useEffect(() => {
    if (!look) return;
    let stopped = false;
    const title = document.title;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const before = icon && { href: icon.href, type: icon.type };
    const added: HTMLElement[] = [];
    const add = (tag: "link" | "meta", values: Record<string, string>) => {
      const element = document.createElement(tag);
      for (const [name, value] of Object.entries(values)) element.setAttribute(name, value);
      document.head.append(element);
      added.push(element);
    };
    document.title = look.firmName;
    add("meta", { name: "apple-mobile-web-app-title", content: look.firmName.slice(0, 30) });
    add("meta", { name: "theme-color", content: safeColours(look).deep });
    Promise.all([drawIcon(look, 192), drawIcon(look, 512)]).then(([small, large]) => {
      if (stopped || !small || !large) return;
      if (icon) { icon.type = "image/png"; icon.href = small; }
      add("link", { rel: "apple-touch-icon", href: small });
      const start = `${window.location.origin}${startPath}`;
      const manifest = {
        id: start, name: look.firmName, short_name: look.firmName.slice(0, 30), start_url: start, scope: `${window.location.origin}/`, display: "standalone",
        background_color: "#ffffff", theme_color: safeColours(look).deep,
        icons: [{ src: small, sizes: "192x192", type: "image/png" }, { src: large, sizes: "512x512", type: "image/png" }],
      };
      add("link", { rel: "manifest", href: `data:application/manifest+json,${encodeURIComponent(JSON.stringify(manifest))}` });
    }).catch(() => undefined);
    return () => {
      stopped = true;
      document.title = title;
      if (icon && before) { icon.href = before.href; icon.type = before.type; }
      added.forEach((element) => element.remove());
    };
  }, [key, startPath]);
}
