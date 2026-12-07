// Stable IDs preserve saved progress when document labels are edited later.
export type ComplianceSide = "buyer" | "seller";
export type ComplianceFolderDefinition = {
  id: string;
  name: string;
  description: string;
  items: {
    id: string;
    name: string;
    review?: boolean;
    emailReviewId?: string;
  }[];
};
export const complianceLists: Record<
  ComplianceSide,
  ComplianceFolderDefinition[]
> = {
  buyer: [
    {
      id: "01",
      name: "Buyer Representation & Disclosures",
      description:
        "Signed before writing an offer / non-property-specific paperwork. Go through it once the file is in contract.",
      items: [
        {
          id: "01.consumer-guide",
          name: "Consumer Guide",
        },
        {
          id: "01.exclusive-buyer-representation-agreement",
          name: "Exclusive Buyer Representation Agreement",
        },
        {
          id: "01.team-appointment-of-agent",
          name: "Team Appointment of Agent",
        },
        {
          id: "01.affiliated-business-disclosure",
          name: "Affiliated Business Disclosure",
        },
        {
          id: "01.geo-title-aba-if-closing-with-geo",
          name: "Geo Title ABA (if closing with Geo)",
        },
        {
          id: "01.for-your-protection-get-a-home-inspection",
          name: "For Your Protection: Get a Home Inspection",
        },
        {
          id: "01.hto-team-disclosure-buyer-signed",
          name: "HTO Team Disclosure (buyer-signed)",
        },
        {
          id: "01.buyer-launch-checklist",
          name: "Buyer Launch Checklist",
        },
        {
          id: "01.referral-paperwork-if-applicable",
          name: "Referral Paperwork (if applicable)",
        },
      ],
    },
    {
      id: "02",
      name: "Contract Acceptance & Property Disclosures",
      description:
        "The executed purchase agreement, supporting offer documents, and property-specific disclosures.",
      items: [
        {
          id: "02.transaction-form-fe",
          name: "Transaction Form (FE)",
        },
        {
          id: "02.pre-approval-letter-proof-of-funds",
          name: "Pre-Approval Letter / Proof of Funds",
        },
        {
          id: "02.purchase-contract-fe",
          name: "Purchase Contract (FE)",
        },
        {
          id: "02.counter-offers-numbered-in-order",
          name: "Counter Offers (numbered, in order)",
        },
        {
          id: "02.addenda-to-original-offer-if-applicable",
          name: "Addenda to Original Offer (if applicable)",
        },
        {
          id: "02.agency-disclosure-fe",
          name: "Agency Disclosure (FE)",
        },
        {
          id: "02.hto-team-disclosure-fe",
          name: "HTO Team Disclosure (FE)",
        },
        {
          id: "02.rpd-or-exemption-fe",
          name: "RPD or Exemption (FE)",
        },
        {
          id: "02.lbp-if-built-before-1978-fe",
          name: "LBP (if built before 1978, FE)",
        },
        {
          id: "02.protect-your-family-if-built-before-1978-fe",
          name: "Protect Your Family (if built before 1978, FE)",
        },
        {
          id: "02.hoa-docs-if-applicable",
          name: "HOA docs (if applicable)",
        },
        {
          id: "02.submit-for-review",
          name: "Submit for review",
          review: true,
        },
      ],
    },
    {
      id: "03",
      name: "Earnest Money",
      description: "Anything earnest money related",
      items: [
        {
          id: "03.earnest-money-receipt",
          name: "Earnest Money Receipt",
        },
      ],
    },
    {
      id: "04",
      name: "Inspections & Remedies",
      description: "Anything inspection related",
      items: [
        {
          id: "04.inspection-reports",
          name: "Inspection Reports",
        },
        {
          id: "04.buyer-s-request-to-remedy",
          name: "Buyer's Request to Remedy",
        },
        {
          id: "04.seller-s-response-to-remedy-request-fe",
          name: "Seller's Response to Remedy Request (FE)",
        },
        {
          id: "04.buyer-s-waiver-of-request-to-remedy-if-used",
          name: "Buyer's Waiver of Request to Remedy (if used)",
        },
        {
          id: "04.remedy-receipts-invoices",
          name: "Remedy Receipts / Invoices",
        },
      ],
    },
    {
      id: "05",
      name: "Addendums",
      description:
        "Signatures needed. Post-acceptance extensions, modifications and agreements: extended dates, buyer name or price changes, contingency waivers, lender changes, post-closing possession, short sale addendum, anything that comes up. Add each one by name as it comes up.",
      items: [],
    },
    {
      id: "06",
      name: "Financing, Title & Supporting Docs",
      description:
        "Information only, no contract change. Financing, appraisal, title, survey, warranty, etc.",
      items: [
        {
          id: "06.home-warranty-order-invoice-if-applicable",
          name: "Home Warranty Order / Invoice (if applicable)",
        },
        {
          id: "06.loan-commitment",
          name: "Loan Commitment",
        },
        {
          id: "06.title-commitment",
          name: "Title Commitment",
        },
        {
          id: "06.appraisal-if-provided",
          name: "Appraisal (if provided)",
        },
        {
          id: "06.survey-if-ordered",
          name: "Survey (if ordered)",
        },
        {
          id: "06.clear-to-close-if-the-lender-sends-it-in-writing",
          name: "Clear to Close (if the lender sends it in writing)",
        },
      ],
    },
    {
      id: "07",
      name: "Closing",
      description: "",
      items: [
        {
          id: "07.alta-final-settlement-statement",
          name: "ALTA / Final Settlement Statement",
        },
        {
          id: "07.sa-commission-split-agreement",
          name: "SA Commission Split Agreement",
        },
        {
          id: "07.hto-commission-slips",
          name: "HTO Commission Slips",
        },
        {
          id: "07.submit-for-review",
          name: "Submit for review",
          review: true,
        },
        {
          id: "07.executed-alta-final-settlement-statement",
          name: "Executed ALTA / Final Settlement Statement",
        },
        {
          id: "07.submit-for-review-2",
          name: "Submit for review",
          review: true,
        },
      ],
    },
    {
      id: "08",
      name: "Termination",
      description: "Only if needed",
      items: [
        {
          id: "08.buyer-s-notice-of-termination",
          name: "Buyer's Notice of Termination",
        },
        {
          id: "08.mutual-release",
          name: "Mutual Release",
        },
        {
          id: "08.notice-of-short-sale-contract-termination-if-short-sale",
          name: "Notice of Short Sale Contract Termination (if short sale)",
        },
        {
          id: "08.submit-for-review",
          name: "Submit for review",
          review: true,
        },
      ],
    },
  ],
  seller: [
    {
      id: "01",
      name: "Listing Documents & Disclosures",
      description: "",
      items: [
        {
          id: "01.hh-transaction-form",
          name: "HH Transaction Form",
        },
        {
          id: "01.consumer-guide",
          name: "Consumer Guide",
        },
        {
          id: "01.residential-input-form",
          name: "Residential Input Form",
        },
        {
          id: "01.ers-listing-agreement",
          name: "ERS Listing Agreement",
        },
        {
          id: "01.brokerage-exclusive",
          name: "Brokerage Exclusive",
        },
        {
          id: "01.team-appointment-of-agent-hto-team",
          name: "Team Appointment of Agent (HTO / Team)",
        },
        {
          id: "01.hto-team-disclosure-seller-signed",
          name: "HTO Team Disclosure (seller-signed)",
        },
        {
          id: "01.rpd-or-exemption-seller-signed",
          name: "RPD or Exemption (seller-signed)",
        },
        {
          id: "01.lbp-if-applicable-seller-signed",
          name: "LBP (if applicable, seller-signed)",
        },
        {
          id: "01.affiliated-business-disclosure",
          name: "Affiliated Business Disclosure",
        },
        {
          id: "01.geo-title-aba-when-working-with-geo",
          name: "Geo Title ABA (when working with Geo)",
        },
        {
          id: "01.prior-title-policy-reissue-discount-10-yrs",
          name: "Prior Title Policy / Reissue Discount (10 yrs)",
        },
        {
          id: "01.homegard-app-or-opt-out",
          name: "HomeGard App (or opt out)",
        },
        {
          id: "01.listing-winterization-nov-mar",
          name: "Listing Winterization (Nov–Mar)",
        },
        {
          id: "01.energy-green-checklist",
          name: "Energy/Green Checklist",
        },
        {
          id: "01.referral-paperwork-if-applicable",
          name: "Referral Paperwork (if applicable)",
        },
        {
          id: "01.submit-for-review",
          name: "Submit for review",
          review: true,
        },
      ],
    },
    {
      id: "02",
      name: "Contract Acceptance",
      description: "",
      items: [
        {
          id: "02.updated-transaction-form-with-buyer-side",
          name: "Updated Transaction Form with Buyer Side",
        },
        {
          id: "02.purchase-contract-fully-executed",
          name: "Purchase Contract (fully executed)",
        },
        {
          id: "02.counter-offers-numbered-in-order",
          name: "Counter Offers (numbered, in order)",
        },
        {
          id: "02.addenda-to-original-offer-if-applicable",
          name: "Addenda to Original Offer (if applicable)",
        },
        {
          id: "02.agency-disclosure-fe",
          name: "Agency Disclosure (FE)",
        },
        {
          id: "02.hto-team-disclosure-fe",
          name: "HTO Team Disclosure (FE)",
        },
        {
          id: "02.rpd-fe",
          name: "RPD (FE)",
        },
        {
          id: "02.lbp-if-applicable-fe",
          name: "LBP (if applicable, FE)",
        },
        {
          id: "02.buyer-pre-approval-letter-proof-of-funds",
          name: "Buyer Pre-Approval Letter / Proof of Funds",
        },
        {
          id: "02.hoa-docs-if-applicable",
          name: "HOA docs (if applicable)",
        },
        {
          id: "02.submit-for-review",
          name: "Submit for review",
          review: true,
        },
      ],
    },
    {
      id: "03",
      name: "Earnest Money",
      description: "Anything earnest money related",
      items: [
        {
          id: "03.earnest-money-receipt",
          name: "Earnest Money Receipt",
        },
      ],
    },
    {
      id: "04",
      name: "Inspections & Remedies",
      description: "Anything inspection related",
      items: [
        {
          id: "04.inspection-reports-if-provided",
          name: "Inspection Reports (if provided)",
        },
        {
          id: "04.request-to-remedy",
          name: "Request to Remedy",
        },
        {
          id: "04.seller-s-response-to-remedy-request-fe",
          name: "Seller's Response to Remedy Request (FE)",
        },
        {
          id: "04.remedy-receipts-invoices",
          name: "Remedy Receipts / Invoices",
        },
      ],
    },
    {
      id: "05",
      name: "Addendums",
      description:
        "Signatures needed. Post-acceptance extensions, modifications and agreements. Add each one by name as it comes up.",
      items: [],
    },
    {
      id: "06",
      name: "Financing, Title & Supporting Docs",
      description: "Information only, no contract change.",
      items: [
        {
          id: "06.home-warranty-order-invoice-if-applicable",
          name: "Home Warranty Order / Invoice (if applicable)",
        },
        {
          id: "06.title-commitment-if-provided",
          name: "Title Commitment (if provided)",
        },
        {
          id: "06.loan-commitment-if-received-from-buyer-s-agent",
          name: "Loan Commitment (if received from buyer's agent)",
        },
        {
          id: "06.appraisal-if-provided",
          name: "Appraisal (if provided)",
        },
        {
          id: "06.payoff-request-payoff-letter-if-applicable",
          name: "Payoff Request / Payoff Letter (if applicable)",
        },
        {
          id: "06.clear-to-close-if-the-lender-sends-it-in-writing",
          name: "Clear to Close (if the lender sends it in writing)",
        },
      ],
    },
    {
      id: "07",
      name: "Closing",
      description: "",
      items: [
        {
          id: "07.alta-final-settlement-statement",
          name: "ALTA / Final Settlement Statement",
        },
        {
          id: "07.sa-commission-split-agreement",
          name: "SA Commission Split Agreement",
        },
        {
          id: "07.hto-commission-slips",
          name: "HTO Commission Slips",
        },
        {
          id: "07.submit-for-review",
          name: "Submit for review",
          review: true,
        },
        {
          id: "07.executed-alta-final-settlement-statement",
          name: "Executed ALTA / Final Settlement Statement",
        },
        {
          id: "07.submit-for-review-2",
          name: "Submit for review",
          review: true,
        },
      ],
    },
    {
      id: "08",
      name: "Termination",
      description: "Only if needed",
      items: [
        {
          id: "08.mutual-release",
          name: "Mutual Release",
        },
        {
          id: "08.seller-s-notice-of-termination",
          name: "Seller's Notice of Termination",
        },
        {
          id: "08.submit-for-review",
          name: "Submit for review",
          review: true,
        },
      ],
    },
  ],
};

// Derive the notification rows from the same lists so every review row, including
// both closing-folder submissions, has its own stable, paired email row.
for (const folders of Object.values(complianceLists))
  for (const folder of folders) {
    folder.items = folder.items.flatMap((item) =>
      item.review
        ? [
            {
              id: item.id + ".email-agent",
              name: "Email agent: file is ready to submit",
              emailReviewId: item.id,
            },
            item,
          ]
        : [item],
    );
  }
