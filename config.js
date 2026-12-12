/*
 * TableSnap - central configuration (web tool + guide). Twin of extension/config.js.
 * Edit ONLY this file to change links used by index.html / guide.html.
 */
const TABLESNAP_CONFIG = Object.freeze({
  // Replace with your Make affiliate link
  AFFILIATE_MAKE_URL: "https://www.make.com/en/register?pc=k123acpe3",

  // Replace with your n8n affiliate link
  AFFILIATE_N8N_URL: "https://n8n.io/cloud/",

  // Public URL of this site once deployed (Cloudflare Pages / Vercel / GitHub Pages)
  WEB_TOOL_URL: "https://n45rrwtv5y-oss.github.io/tablesnap",

  // Replace with your Chrome Web Store listing URL after the extension is published
  CHROME_STORE_URL: "https://chromewebstore.google.com/"
});
if (typeof module === "object" && module.exports) { module.exports = TABLESNAP_CONFIG; }
