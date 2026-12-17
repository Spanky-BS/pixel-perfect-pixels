/** Client-facing company identity for documents. Settings override the display name only. */
export const COMPANY = {
  name: "Haustechnik Nordwestschweiz",
  street: "Bruderholzstrasse 14",
  zipCity: "4153 Reinach BL",
  /** Kontoinhaber gemäss Einzahlungsschein – steht im QR-Zahlteil bei «Zahlbar an». */
  accountHolder: "Haustechnik-NWS Simonato",
  phone: "079 557 41 53",
  email: "info@haustechnik-nws.ch",
  website: "www.haustechnik-nws.ch",
  logoUrl: "/brand/hn-logo.jpg",
} as const;
