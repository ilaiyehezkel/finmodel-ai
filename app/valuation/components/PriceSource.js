// Share prices on public pages come from Narwhal API (lib/market/narwhal.js).
// On free credit, Narwhal's terms require a visible "Data by Narwhal API"
// link to https://narwhalapi.com on every page that shows their data; every
// valuation page carries it (ValuationShell), and it sits next to the price
// in the company strip too.
import { closingPriceLabel } from "../../../lib/valuation/wording";

export const NARWHAL_URL = "https://narwhalapi.com";

export function NarwhalCredit({ className = "" }) {
  return <a className={`narwhal-credit ${className}`} href={NARWHAL_URL} target="_blank" rel="noopener noreferrer">Data by Narwhal API</a>;
}

// "Closing price on Dec 18, 2026", with the note when the monthly credit
// limit kept an older saved close.
export function PriceDateNote({ company }) {
  if (!company?.priceDate) return company?.priceNote ? <span className="price-note">{company.priceNote}</span> : null;
  return (
    <>
      {company.priceNote ? <span className="price-note">{company.priceNote}</span> : null}
      {company.priceNote ? " · " : null}
      <NarwhalCredit />
    </>
  );
}

export function priceLabel(company) {
  return company?.priceDate ? closingPriceLabel(company.priceDate) : "Price";
}
