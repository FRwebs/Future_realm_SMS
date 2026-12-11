import type { Metadata } from "next";

import { CatalogueImportView } from "@/components/modules/lesson-notes-views";

export const metadata: Metadata = { title: "Lesson Notes · Import a curriculum", description: "Load your school's subject outlines from Excel." };

export default function CatalogueImportPage() {
  return <CatalogueImportView />;
}
