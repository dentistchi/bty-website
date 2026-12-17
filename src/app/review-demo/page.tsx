import type { Metadata } from "next";
import { headers } from "next/headers";
import ReviewDemo from "@/components/review-demo/ReviewDemo";

export const metadata: Metadata = {
  title: "BTY Arena App Review Demo",
  robots: { index: false, follow: false },
};

export default async function ReviewDemoPage() {
  const locale = (await headers()).get("x-locale") === "ko" ? "ko" : "en";
  return <ReviewDemo locale={locale} />;
}
