import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import { findAll, textContent } from "domutils";
import type { Element } from "domhandler";
import { completeSite } from "../../apps/web/app/(marketing)/_components/complete-site-reference";
const document = parseDocument(completeSite.onboarding.body);
const elements = (predicate: (el: Element) => boolean) =>
  findAll(predicate, document.children);
const heading = (text: string) =>
  elements((el) => el.name === "h2" && textContent(el) === text)[0];
const within = (root: Element, name: string) =>
  findAll((el) => el.name === name, root.children);

describe("public onboarding connection choices", () => {
  it("has exactly the three centered onboarding step titles and descriptions", () => {
    const grid = elements(
      (el) => el.attribs.class === "weatherly-onboarding-steps",
    )[0];
    expect(within(grid, "span").map(textContent)).toEqual(["01", "02", "03"]);
    expect(within(grid, "h3").map(textContent)).toEqual([
      "Connect.",
      "Review the Agreement.",
      "Sign & Get Started.",
    ]);
    expect(within(grid, "p").map(textContent)).toEqual([
      "Book a quick call to see how it works.",
      "It arrives in your email.",
      "Sign the agreement, and you'll receive an invite to set up your Agent Portal.",
    ]);
  });
  it("keeps the call note phrase together and the booking action in place", () => {
    const nowrap = elements(
      (el) =>
        el.name === "span" && el.attribs.style?.includes("white-space: nowrap"),
    );
    expect(nowrap.map(textContent)).toContain("15–30 minutes");
    const booking = elements((el) => "data-book-call" in el.attribs)[0];
    expect(booking.attribs.href).toBe("#book-call");
    expect(textContent(booking)).toBe("BOOK YOUR CALL");
  });
  it("replaces Prefer Email with contact links and an addressed email action, without a submission form", () => {
    const card = heading("Prefer Email?").parent as Element;
    expect(card.name).toBe("div");
    expect(within(card, "form")).toHaveLength(0);
    expect(within(card, "input")).toHaveLength(0);
    expect(textContent(card)).toContain(
      "Feel free to reach out with any questions. I'm happy to help. Once you're ready to move forward, request your service agreement below.",
    );
    const links = within(card, "a");
    expect(
      links.find((el) => textContent(el) === "ireland@weatherlytc.com")?.attribs
        .href,
    ).toBe("mailto:ireland@weatherlytc.com");
    expect(
      links.find((el) => textContent(el) === "419-366-5265")?.attribs.href,
    ).toBe("tel:+14193665265");
    const email = new URL(
      links.find((el) => textContent(el) === "EMAIL ME")!.attribs.href,
    );
    expect(email.protocol).toBe("mailto:");
    expect(email.pathname).toBe("ireland@weatherlytc.com");
    expect(email.searchParams.get("subject")).toBe(
      "Question about Weatherly TC",
    );
    expect(
      elements(
        (el) =>
          el.name === "form" &&
          el.attribs["data-reference-form"] === "information",
      ),
    ).toHaveLength(0);
  });
  it("retains the service-agreement form and the original field contract", () => {
    const form = elements(
      (el) =>
        el.name === "form" &&
        el.attribs["data-reference-form"] === "service_agreement",
    )[0];
    expect(within(form, "input").map((el) => el.attribs.name)).toEqual([
      "name",
      "email",
      "brokerage",
      "team",
      "officeAddress",
    ]);
    expect(within(form, "button").map(textContent)).toEqual([
      "REQUEST SERVICE AGREEMENT",
    ]);
    expect(
      within(form, "input").find((el) => el.attribs.name === "brokerage")
        ?.attribs.value,
    ).toBe("Howard Hanna Real Estate Services");
  });
});
