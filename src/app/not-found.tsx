import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found | FutureRealm SMS" };

/** An address that matches nothing at all, outside anyone's signed-in frame. */
export default function NotFound() {
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f7faf8", color: "#0d2315", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <div style={{ maxWidth: 440, padding: 32, textAlign: "center" }}>
        <h1 style={{ fontSize: 22, margin: "0 0 10px" }}>We could not find that page</h1>
        <p style={{ color: "#435048", lineHeight: 1.6, margin: "0 0 22px" }}>The address may be incomplete, or the page may have been moved or deleted.</p>
        <Link href="/" style={{ background: "#0d2315", color: "#fff", borderRadius: 11, padding: "12px 22px", fontSize: 14, fontWeight: 600, textDecoration: "none" }}>Go to the start</Link>
      </div>
    </main>
  );
}
