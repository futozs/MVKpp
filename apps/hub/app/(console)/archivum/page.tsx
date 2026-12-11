import type { Metadata } from "next";
import { ArchivePage } from "@/components/pages/ArchivePage";

export const metadata: Metadata = { title: "Archívum" };

export default function Page() {
  return <ArchivePage />;
}
