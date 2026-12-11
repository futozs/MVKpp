"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/errorReport";

/** Ha az egész app összeomlik renderelés közben: jelentjük, és egy újratöltő képernyőt mutatunk. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => reportClientError("render", error), [error]);

  return (
    <html lang="hu">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", background: "#090D0C", color: "#E8EFEC", fontFamily: "system-ui, sans-serif" }}>
        <main style={{ maxWidth: 360, padding: 24, textAlign: "center" }}>
          <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Valami elromlott</h1>
          <p style={{ fontSize: 14, lineHeight: 1.5, margin: "0 0 20px", color: "#9FB0A9" }}>Az oldal hibába futott. A hibát feljegyeztük, újratöltés után általában rendben lesz.</p>
          <button
            type="button"
            onClick={() => location.reload()}
            style={{ font: "600 14px system-ui, sans-serif", padding: "10px 18px", borderRadius: 10, border: 0, background: "#1FB574", color: "#090D0C", cursor: "pointer" }}
          >
            Újratöltés
          </button>
        </main>
      </body>
    </html>
  );
}
