/**
 * Minimal HTML escape for text inlined into our server-rendered
 * OAuth closing pages. Covers the five characters that matter for
 * preventing script injection in element content and attribute
 * values: & < > " '. Do not use for JSON-in-<script> — use
 * JSON.stringify for that.
 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
