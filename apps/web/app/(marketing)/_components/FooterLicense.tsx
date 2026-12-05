"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./reference-marketing.module.css";

export function FooterLicense() {
  const row = useRef<HTMLParagraphElement>(null);
  const [wrapped, setWrapped] = useState(false);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () => {
      const parts = element.querySelectorAll<HTMLElement>(
        "[data-license-part]",
      );
      const width = Array.from(parts).reduce(
        (total, part) => total + part.getBoundingClientRect().width,
        0,
      );
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      setWrapped(width + 2 * gap > element.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element
      .querySelectorAll("[data-license-part]")
      .forEach((part) => observer.observe(part));
    measure();
    return () => observer.disconnect();
  }, []);
  return (
    <p className={styles.license} ref={row} data-wrapped={wrapped}>
      <span data-license-part>Ireland Weatherly, REALTOR®</span>
      <span
        className={styles.licenseSeparator}
        data-license-part
        aria-hidden="true"
      >
        |
      </span>
      <span className={styles.licenseBrokerage}>
        <span data-license-part>Howard Hanna Real Estate Services</span>
      </span>
    </p>
  );
}
