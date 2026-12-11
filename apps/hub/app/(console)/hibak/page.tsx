import type { Metadata } from "next";
import { ErrorsPage } from "@/components/pages/ErrorsPage";

export const metadata: Metadata = { title: "Hibák" };

export default function Page() {
  return <ErrorsPage />;
}
