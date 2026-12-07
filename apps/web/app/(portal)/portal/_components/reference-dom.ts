import { buildReferenceReview } from "./reference-review";
import type { ReferenceIntake } from "./reference-model";
export const escapeHtml = (s: unknown) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export function readFields(root: HTMLElement) {
  const fields: Record<string, string | boolean> = {};
  root
    .querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input[name],select[name],textarea[name]")
    .forEach((el) => {
      if (
        el instanceof HTMLInputElement &&
        ["file", "button", "submit"].includes(el.type)
      )
        return;
      if (el instanceof HTMLInputElement && el.type === "radio") {
        if (el.checked) fields[el.name] = el.value;
        return;
      }
      fields[el.name] =
        el instanceof HTMLInputElement && el.type === "checkbox"
          ? el.checked
          : el.value;
    });
  return fields;
}
export function setFields(
  root: HTMLElement,
  fields: Record<string, string | boolean>,
) {
  root
    .querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input[name],select[name],textarea[name]")
    .forEach((el) => {
      if (!(el.name in fields)) return;
      const v = fields[el.name];
      if (el instanceof HTMLInputElement && el.type === "file") return;
      if (el instanceof HTMLInputElement && el.type === "radio")
        el.checked = el.value === v;
      else if (el instanceof HTMLInputElement && el.type === "checkbox")
        el.checked = !!v;
      else el.value = String(v);
    });
}
export function addPerson(
  root: HTMLElement,
  kind: "b" | "c",
  index: number,
  side: string,
) {
  const host = root.querySelector(kind === "b" ? "#buyers" : "#contacts")!;
  const d = document.createElement("div");
  d.className = "person";
  d.dataset.k = String(index);
  const fields =
    kind === "b"
      ? ["name", "email", "phone"]
      : ["name", "email", "phone", "rel"];
  d.innerHTML = `<div class="person-head"><h3 class="ptitle"></h3><button type="button" class="link quiet" data-rm>Remove</button></div><div class="grid ${kind === "b" ? "g3" : "g2"}">${fields.map((field) => `<div class="field"><label class="lbl" for="${kind}${index}_${field}">${{ name: "Name", email: "Email", phone: "Phone", rel: "Relationship to client" }[field]}${kind === "b" ? ' <span class="req">*</span>' : ""}</label><input type="${field === "email" ? "email" : field === "phone" ? "tel" : "text"}" id="${kind}${index}_${field}" name="${kind}${index}_${field}"${field === "rel" ? ' placeholder="Parent, child, etc."' : ""}></div>`).join("")}</div>`;
  host.append(d);
  relabelPeople(root, side);
}
export function relabelPeople(root: HTMLElement, side: string) {
  for (const [id, title] of [
    ["buyers", side === "seller" ? "Seller" : "Buyer"],
    ["contacts", "Contact"],
  ]) {
    const people = root.querySelectorAll<HTMLElement>("#" + id + " .person");
    people.forEach((p, i) => {
      p.querySelector(".ptitle")!.textContent = title + " " + (i + 1);
      p.querySelector<HTMLButtonElement>("[data-rm]")!.hidden =
        people.length === 1;
    });
  }
  root.querySelector<HTMLElement>("#relWrap")!.hidden =
    root.querySelectorAll("#buyers .person").length < 2;
}
export function syncConditions(root: HTMLElement) {
  const fields = readFields(root);
  root.querySelectorAll<HTMLElement>("[data-show]").forEach((el) => {
    const [key, wanted] = el.dataset.show!.split("=");
    const v =
      typeof fields[key] === "boolean"
        ? fields[key]
          ? "on"
          : ""
        : String(fields[key] ?? "");
    el.hidden = !wanted.split("|").includes(v);
  });
  const giftTotal = root.querySelector("#giftTotal");
  if (giftTotal) giftTotal.textContent = (fields.tier || "—") + " · [$ price]";
}
export function renderStep(
  root: HTMLElement,
  step: number,
  ref: ReferenceIntake,
  homeTeamOhio = false,
  offerClosingGifts = true,
) {
  root
    .querySelectorAll<HTMLElement>(".step")
    .forEach((el, i) => (el.hidden = i !== step));
  root.querySelector<HTMLElement>("#back")!.style.visibility =
    step === 0 ? "hidden" : "visible";
  root.querySelector<HTMLElement>("#actions")!.hidden = step === 6;
  root.querySelector("#next")!.textContent =
    step === 5 ? "Submit transaction" : "Continue";
  const steps = [...root.querySelectorAll<HTMLElement>(".step")].slice(0, 6);
  root.querySelector("#nav")!.innerHTML = steps
    .map(
      (el, i) =>
        `<li><button type="button" class="${i === step ? "active" : i < step || step === 6 ? "done" : "todo"}" data-go="${i}"${i === step ? ' aria-current="step"' : ""}><span class="dot"><span>${i + 1}</span></span>${escapeHtml(el.dataset.label)}</button></li>`,
    )
    .join("");
  const nav = root.querySelector<HTMLElement>("#nav")!;
  const active = nav.querySelector<HTMLElement>(".active");
  if (active && nav.scrollWidth > nav.clientWidth) {
    const item = active.getBoundingClientRect(),
      rail = nav.getBoundingClientRect();
    nav.scrollLeft +=
      item.left - rail.left - (nav.clientWidth - item.width) / 2;
  }
  if (step === 5) {
    const files = Object.fromEntries(
      ["contractDocs", "hoaFiles", "utilFiles", "policyFiles"].map((key) => [
        key,
        (ref.uploads[key] || []).map((id) => ({
          name: ref.fileNames[id] || "Saved private document",
        })),
      ]),
    );
    buildReferenceReview(
      root,
      ref.variant,
      files,
      homeTeamOhio,
      offerClosingGifts,
    );
  }
  if (step === 6) {
    root.querySelector("#doneAddr")!.textContent =
      [ref.fields.a_num, ref.fields.a_street].filter(Boolean).join(" ") ||
      "your property";
  }
}
