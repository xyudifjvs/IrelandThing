export function serviceLevelsBody(body: string, offerClosingGifts: boolean) {
  if (offerClosingGifts) return body;
  const title = body.indexOf(">Closing Gift Concierge</h2>");
  if (title < 0) return body;
  const start = body.lastIndexOf('<div style="background: #FFFFFF;', title);
  const end = body.lastIndexOf("</div>\n</section>");
  if (start < 0 || end < start) return body;
  return (
    body.slice(0, start) +
    `
  <div class="weatherly-coming-soon">
    <p class="coming-label">COMING SOON</p>
    <h2>More ways I can help</h2>
    <div class="coming-columns">
      <div><h3>Closing Gift Concierge</h3><p>Curated closing gifts, with ordering and delivery handled for you so your gift is ready on closing day.</p></div>
      <div><h3>Listing Coordination</h3><p>Full listing support, from pre-listing paperwork through listing coordination and transaction management.</p></div>
    </div>
  </div>\n` +
    body.slice(end)
  );
}
