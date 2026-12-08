import { EB_Garamond } from "next/font/google";
import { publicMetadata } from "../../_lib/seo";
import ReferenceSitePage from "../_components/ReferenceSitePage";
const faqQ = EB_Garamond({
  subsets: ["latin"],
  weight: "400",
  variable: "--weatherly-faq-q",
  display: "swap",
  preload: false,
});
export const metadata = {
  ...publicMetadata("/contact"),
  title: { absolute: "FAQ & Contact · Weatherly Transaction Co." },
};
export default function Page() {
  return (
    <div className={faqQ.variable}>
      <ReferenceSitePage page="contact" />
    </div>
  );
}
