/** Reads a visiting card inside the browser. The card never leaves the advocate's device. */
import { toHex } from "@/lib/chamberIdentity";

const MAX_SIDE = 1600;

function canvasOf(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser cannot read pictures.");
  return { canvas, context };
}

/** One canvas per side of the card (at most the first two pages of a PDF). */
export async function readCard(file: File): Promise<HTMLCanvasElement[]> {
  if (file.size > 15 * 1024 * 1024) throw new Error("Choose a file under 15 MB.");
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const [pdfjs, { default: PdfWorker }] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker")]);
    const port = new PdfWorker();
    const worker = new pdfjs.PDFWorker({ port } as unknown as ConstructorParameters<typeof pdfjs.PDFWorker>[0]);
    try {
      const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer(), worker, isEvalSupported: false }).promise;
      const sides: HTMLCanvasElement[] = [];
      for (let number = 1; number <= Math.min(2, pdf.numPages); number += 1) {
        const page = await pdf.getPage(number);
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: MAX_SIDE / Math.max(size.width, size.height) });
        const { canvas, context } = canvasOf(viewport.width, viewport.height);
        // "print" keeps reading when the tab is in the background; the default waits for the screen.
        await page.render({ canvasContext: context, viewport, intent: "print" }).promise;
        sides.push(canvas);
      }
      return sides;
    } catch {
      throw new Error("This PDF could not be opened. Try a photo of the card.");
    } finally {
      worker.destroy();
      port.terminate();
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("This picture could not be opened. Use a JPG, PNG or PDF."); });
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const { canvas, context } = canvasOf(image.naturalWidth * scale, image.naturalHeight * scale);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return [canvas];
  } finally {
    URL.revokeObjectURL(url);
  }
}

const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The card's main colours, strongest first. Paper white, greys and shadows are ignored. */
export function findColours(sides: HTMLCanvasElement[]): string[] {
  const bins = new Map<number, { sum: number[]; count: number; score: number }>();
  // Small but vivid marks, such as a coloured emblem, grouped by hue so they are not lost.
  const vivid = Array.from({ length: 12 }, () => ({ sum: [0, 0, 0], count: 0 }));
  for (const side of sides) {
    const scale = 480 / Math.max(side.width, side.height);
    const { canvas, context } = canvasOf(side.width * scale, side.height * scale);
    context.drawImage(side, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let at = 0; at < data.length; at += 4) {
      const rgb = [data[at], data[at + 1], data[at + 2]];
      const max = Math.max(...rgb), strength = max ? (max - Math.min(...rgb)) / max : 0;
      if (max < 45 || strength < 0.25 || max - Math.min(...rgb) < 28) continue;
      const key = (rgb[0] >> 5) * 64 + (rgb[1] >> 5) * 8 + (rgb[2] >> 5);
      const bin = bins.get(key) || { sum: [0, 0, 0], count: 0, score: 0 };
      rgb.forEach((part, index) => { bin.sum[index] += part; });
      bin.count += 1;
      bin.score += 0.4 + strength;
      bins.set(key, bin);
      if (strength > 0.4 && max > 80) {
        const mark = vivid[Math.floor(hueOf(toHex(rgb)) / 30) % 12];
        rgb.forEach((part, index) => { mark.sum[index] += part; });
        mark.count += 1;
      }
    }
  }
  const found: number[][] = [];
  for (const bin of [...bins.values()].filter((item) => item.count > 50).sort((a, b) => b.score - a.score)) {
    const colour = bin.sum.map((part) => part / bin.count);
    if (found.every((other) => distance(other, colour) > 70)) found.push(colour);
    if (found.length === 5) break;
  }
  const colours = found.map(toHex);
  const mark = vivid.filter((item) => item.count > 40).sort((a, b) => b.count - a.count).map((item) => toHex(item.sum.map((part) => part / item.count)))
    .find((hex) => colours.every((other) => hueGap(hex, other) > 40));
  return mark ? [...colours, mark] : colours;
}

const chroma = (hex: string) => { const parts = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)); return { parts, spread: Math.max(...parts) - Math.min(...parts) }; };
const hueOf = (hex: string) => {
  const { parts: [r, g, b], spread } = chroma(hex);
  if (!spread) return 0;
  const max = Math.max(r, g, b);
  return 60 * (max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4);
};

const hueGap = (a: string, b: string) => { const gap = Math.abs(hueOf(a) - hueOf(b)); return Math.min(gap, 360 - gap); };

/** First colour is the main one; the second is the first that is clearly a different colour. */
export function suggestPair(colours: string[]): { primary: string; accent: string } | null {
  if (!colours.length) return null;
  const [primary, ...rest] = colours;
  const accent = rest.find((hex) => hueGap(hex, primary) > 40);
  return { primary, accent: accent || "#b18938" };
}

export interface Area { x: number; y: number; width: number; height: number }

/** Cuts the logo out. Area is in fractions of the side. Pale paper becomes transparent. */
export function cutLogo(side: HTMLCanvasElement, area: Area, removePaper: boolean): string {
  const width = area.width * side.width, height = area.height * side.height;
  for (let limit = 700; limit >= 150; limit *= 0.7) {
    const scale = Math.min(1, limit / Math.max(width, height));
    const { canvas, context } = canvasOf(width * scale, height * scale);
    context.drawImage(side, area.x * side.width, area.y * side.height, width, height, 0, 0, canvas.width, canvas.height);
    if (removePaper) {
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      for (let at = 0; at < image.data.length; at += 4) {
        const darkest = Math.min(image.data[at], image.data[at + 1], image.data[at + 2]);
        image.data[at + 3] = Math.max(0, Math.min(255, ((205 - darkest) / 60) * 255));
      }
      context.putImageData(image, 0, 0);
    }
    const url = canvas.toDataURL("image/png");
    if (url.length < 500_000) return url;
  }
  throw new Error("The logo is too detailed. Choose a smaller area.");
}
