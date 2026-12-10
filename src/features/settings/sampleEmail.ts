// A small HTML email used by the Diagnostics page to check rendering inside the sandboxed
// frame: inline styles must apply, the remote image must stay blocked, the data: image must
// show, and both links must leave the app (browser / composer) instead of loading in place.

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:; font-src data:; media-src data:";

const DOT =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="#34a853"/></svg>',
  );

export const SAMPLE_EMAIL_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>
  body { margin: 0; padding: 16px; font: 14px/1.5 -apple-system, Helvetica, Arial, sans-serif; color: #202124; background: #fff; }
  .card { border: 1px solid #dadce0; border-radius: 8px; padding: 16px; }
</style></head>
<body>
  <div class="card">
    <h2 style="margin:0 0 8px; color:#1a73e8; font-size:18px">Inline styles work</h2>
    <p style="background:#fef7e0; padding:8px; border-radius:4px">This box should be pale yellow and the heading blue.</p>
    <table style="border-collapse:collapse; margin:8px 0" cellpadding="6">
      <tr><td style="background:#e8f0fe">Table cell</td><td style="background:#e6f4ea">Second cell</td></tr>
    </table>
    <p><img src="${DOT}" width="24" height="24" alt="green dot" style="vertical-align:middle"> A green dot (data: image) should appear here.</p>
    <p><img src="https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_92x30dp.png" alt="[remote image blocked]" width="92" height="30">
       The remote image to the left must <b>not</b> load.</p>
    <p><a href="https://example.com/" style="display:inline-block; background:#1a73e8; color:#fff; padding:8px 14px; border-radius:4px; text-decoration:none">Open example.com</a>
       &nbsp; should open in your browser.</p>
    <p><a href="mailto:someone@example.com?subject=Hello">mailto:someone@example.com</a> should open Snail's composer.</p>
  </div>
</body></html>`;
