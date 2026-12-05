import { escapeEmailText as escape } from "./email-body";
import { sanitizeSignatureHtml, signaturePlainText } from "./signature-html";
import { invitationFrom } from "./agent-invitation-template";

export const serviceAgreementSubject =
  "Your Weatherly Transaction Co. service agreement";
export const serviceAgreementFrom = invitationFrom;
export const serviceAgreementLinkKey = "service_agreement_link";
export function renderServiceAgreementEmail({
  name,
  link,
  signatureHtml = "",
  origin = "https://www.weatherlytc.com",
}: {
  name: string;
  link: string;
  signatureHtml?: string;
  origin?: string;
}) {
  const greeting = `Hi ${name.trim().split(/\s+/)[0] || "there"},`;
  const intro =
    "Thank you for choosing Weatherly Transaction Co.! I look forward to helping your real estate business grow.";
  const firstStep =
    "The first step is to review and electronically sign our Service Agreement, which outlines our services, responsibilities and terms of working together.";
  const next =
    "Once your agreement is signed and approved, I'll send you an invitation to create your Agent Portal account. From there, you'll be able to submit new transactions, track their progress and access important transaction details, all in one convenient place.";
  const direct =
    "While the Agent Portal is a great tool for keeping everything organized, you'll still be working directly with me throughout your transactions! I'll be in touch regularly with updates, reminders and anything else you may need along the way.";
  const questions =
    "If you have questions at any point, please don't hesitate to reach out.";
  const closing = "I look forward to working with you!";
  const safe = sanitizeSignatureHtml(signatureHtml);
  const buttonStyle =
    "display:inline-block;padding:17px 26px;border:1px solid #1e1c1a;border-radius:7px;background:#1e1c1a;color:#ffffff;font-size:18px;font-weight:600;text-decoration:none";
  const button = link
    ? `<a class="agreement-button" data-merge-field="service_agreement_link" href="${escape(link)}" style="${buttonStyle}">Review &amp; Sign Service Agreement</a>`
    : `<span class="agreement-button" aria-disabled="true" style="${buttonStyle}">Review &amp; Sign Service Agreement</span>`;
  const html = `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(serviceAgreementSubject)}</title>
<style>@font-face{font-family:Montserrat;src:url('${escape(origin)}/fonts/process-montserrat-latin.woff2') format('woff2');font-weight:400 600}@font-face{font-family:'Cormorant Garamond';src:url('${escape(origin)}/fonts/cormorant-garamond-latin.woff2') format('woff2');font-weight:400 600}@media(max-width:600px){.outer{padding:16px 10px!important}.content{padding:30px 24px!important}.heading{font-size:34px!important}.agreement-button{display:block!important;text-align:center!important}.logo{width:250px!important;max-width:100%!important}}</style></head>
<body style="margin:0;background:#f6f3ee;color:#1e1c1a;font-family:Montserrat,Arial,sans-serif"><div lang="en" dir="ltr" class="outer" style="padding:32px 20px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #e6ded2">
<tr><td style="padding:36px 24px;text-align:center;border-bottom:1px solid #eee8df"><img class="logo" src="${escape(new URL("/brand/handoffs/weatherly-wordmark.png", origin).href)}" width="290" alt="Weatherly Transaction Co." style="display:block;width:290px;max-width:100%;height:auto;margin:0 auto"></td></tr>
<tr><td class="content" style="padding:38px 48px 44px;font-size:17px;line-height:1.65">
<h1 class="heading" style="font-family:'Cormorant Garamond',Georgia,serif;font-size:42px;line-height:1.15;font-weight:600;margin:0 0 28px">Let's get you started.</h1>
<p style="margin:0 0 24px">${escape(greeting)}</p><p style="margin:0 0 24px">${escape(intro)}</p><p style="margin:0 0 28px">${escape(firstStep)}</p>
${button}
<hr style="border:0;border-top:1px solid #e6ded2;margin:28px 0 20px">
<h2 style="font-family:'Cormorant Garamond',Georgia,serif;font-size:28px;font-weight:600;line-height:1.2;margin:0 0 16px">What happens next?</h2>
<p style="margin:0 0 20px">${escape(next)}</p><p style="margin:0 0 24px">${escape(direct)}</p><p style="margin:0 0 24px">${escape(questions)}</p><p style="margin:0 0 16px">${escape(closing)}</p>
${safe ? `<div style="margin:0;width:600px;min-width:600px;white-space:nowrap;overflow-wrap:normal;word-break:normal">${safe}</div>` : ""}
</td></tr></table></div></body></html>`;
  return {
    html,
    text: [
      "Let's get you started.",
      greeting,
      intro,
      firstStep,
      `Review & Sign Service Agreement: ${link || "[Service agreement link not configured]"}`,
      "What happens next?",
      next,
      direct,
      questions,
      closing,
      signaturePlainText(safe),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
