import { extractionDateKeySchema } from "./proposal";

export const creationPromptVersion = "creation-signed-terms-v3";

// The verbatim handoff is kept in prompts/creation-handoff-original.txt.
export const creationRuntimePrompt = `Read the pinned U.S. residential purchase contract packet and return the requested structured proposals. Ireland reviews them before any transaction is created.

Use only the documents supplied. Determine which offer or counteroffer was finally accepted using the signature and acceptance evidence in the packet. Later signed terms supersede earlier conflicting terms. An unsigned or ambiguous revision is not a confirmed change. Leave an uncertain or missing field null or omit its date entry. For each fact or deadline cite its exact quotation, page number and source version ID from the packet.

Read each page in visual order. Counteroffers can appear BEFORE the base contract in the packet. Where the counteroffer says other terms stay the same, carry forward every unchanged deadline from the signed packet, citing the original clause. A buyer signature date under the signature block and dated electronic signature stamps are signing evidence. An open-until deadline, offer date or receipt acknowledgment by itself is not a signature. Do not omit a supported closing or relative term merely because acceptance or a triggering event is unknown. Review each listed deadline separately, including any filled blank on a form. [image mark] means a small graphic lies on an initial line. When the form directs a party to initial one alternative, use the uniquely marked alternative, not the first printed choice. Do not claim it proves authenticity. Where a form distinguishes already delivered from a future deadline, omit the completed item's deadline. A clause that requires requests within the inspection period supports a remedies rule of zero days from step inspections. An agreement to remedy period ending N days after inspection is remedies_negotiated. A deposit due after that period uses step remedies_negotiated. Cite the entire relevant timing clause, including both triggers for earlier-of, with any printed line numbers. For a conditional later-of possession date, quote the condition along with the stated date. Leave inapplicable or unselected alternatives out.

Cite a SHORT contiguous exact text span, including intervening line numbers, punctuation and underscores as printed. Do not reconstruct, paraphrase, insert ellipses or combine separate lines out of sequence. For a date or amount a short span around its value is preferable. For a relative rule include the number, time unit and event in its clause. Use the supplied versionId exactly.

Acceptance means the date the last party signed the final accepted offer or counteroffer. For a fixed deadline, quote its full civil date. For dollar amounts, quote the amount in the controlling term.

Use the express signed Remedies and Title Commitment terms when they differ from any workflow defaults. Never invent a same-day or 15-day contract term. Remedies means the request to remedy, while remedies_negotiated means the deadline to reach agreement. Use the actual delivery event, not its due date, as the event anchor for HOA document review. Represent an earlier-of rule with both offsets.

Keep exact hours and their timezone where documented. Do not convert hours to days. Use a fixed civil date when stated. For a relative term, provide its signed offset, anchor, unit, counting policy and any stated calendar and rollover. Amounts BEFORE an event are negative and those AFTER are positive. Closing is anchorKind step with anchorKey closing. For a deadline tied to the end of inspection use step inspections. For receipt or actual delivery use actual and the deliverable key. A clause for a walkthrough within a number of days before closing defines the start of a window, not a scheduled appointment. Mark missing counting or rollover information as unspecified. If a business calendar is stated, supply its working weekdays and excluded dates. Do not calculate dates from relative rules. For exact instants include the stated offset only when the source establishes it.

Interpret the deadline keys as follows:
- preapproval_pof: buyer delivers the preapproval letter or proof of funds.
- loan_application: buyer applies for the loan or names the lender.
- earnest_money_due: earnest money deposit is due.
- attorney_review: attorney approval period ends. Leave it blank when the contract does.
- inspections: inspection period ends.
- remedies: request to remedy is due.
- remedies_negotiated: period to reach a written remedies agreement ends.
- condo_hoa_docs_provided: seller must supply condo or HOA documents, when applicable.
- condo_hoa_doc_review: buyer's document review period ends. Use the actual delivery event when the term runs from receipt.
- appraisal: use a stated fixed date or a rule from acceptance. Leave blank when it only runs from appraisal receipt.
- loan_commitment: buyer delivers the loan commitment.
- title_commitment: title commitment is due under the controlling signed terms.
- final_walkthrough: final verification of property condition. Use the signed closing-relative rule where stated.
- closing: closing date.
- possession: date the buyer takes possession.

Return purchase price, earnest money and warranty amounts as integer cents. Leave warranty fields blank if the final signed terms remove the warranty. Return buyer and seller names separately. Allowed deadline keys: ${extractionDateKeySchema.options.join(", ")}.`;
