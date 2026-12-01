export const giftFieldKeys = ["gift", "tier", "giftOpt", "giftAgree"];
export function intakeOfferingHtml(html: string, offerClosingGifts: boolean) {
  if (offerClosingGifts) return html;
  const title = html.indexOf("<h2>Add a closing gift?</h2>");
  if (title < 0) return html;
  const start = html.lastIndexOf('<div class="card">', title);
  const end = html.indexOf("</section>", title);
  return (html.slice(0, start) + html.slice(end)).replaceAll("Notes & gift", "Notes").replaceAll("Notes & closing gift", "Notes");
}
