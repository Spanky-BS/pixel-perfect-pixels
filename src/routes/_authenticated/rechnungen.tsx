import { createFileRoute } from "@tanstack/react-router";
import { InvoiceOverview } from "@/components/InvoiceOverview";

export const Route = createFileRoute("/_authenticated/rechnungen")({
  head: () => ({
    meta: [
      { title: "Rechnungen – Haustechnik Nordwestschweiz" },
      { name: "description", content: "Projekt-, Regie- und Akontorechnungen mit offenen Forderungen und Zahlungseingängen." },
      { property: "og:title", content: "Rechnungen – Haustechnik Nordwestschweiz" },
      { property: "og:description", content: "Projekt-, Regie- und Akontorechnungen mit offenen Forderungen und Zahlungseingängen." },
    ],
  }),
  component: InvoiceOverview,
});
