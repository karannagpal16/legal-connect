import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** While this is on the page, printing prints only its contents. */
export function PrintSheet({ children }: { children: ReactNode }) {
  useEffect(() => {
    // Zero margins keep the browser from printing the site address on the page.
    const page = document.createElement("style");
    page.textContent = "@page { size: A4; margin: 0; }";
    document.head.append(page);
    document.documentElement.dataset.letter = "on";
    return () => { page.remove(); delete document.documentElement.dataset.letter; };
  }, []);
  return createPortal(<div className="lc-print-only">{children}</div>, document.body);
}

/** Browsers name the PDF after the page title. */
export function printPage(name: string) {
  const title = document.title;
  document.title = name.replace(/[\\/:]+/g, "-");
  window.addEventListener("afterprint", () => { document.title = title; }, { once: true });
  window.print();
}
