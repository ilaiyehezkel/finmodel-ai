// Industries whose securities are the business itself (brokers, asset
// managers, lenders, property trusts): their holdings aren't spare cash, so
// statedSecurities.js leaves the figures from tags as they are.
// Health insurers: their bonds partly back medical claims, so only the part
// due within a year counts with cash, whatever line it sits on (Humana and
// Molina show all their bonds as current, UnitedHealth and Centene as
// long-term). CVS owns Aetna; it is filed under drug stores.
const CVS = 64803;
export const isHealthInsurer = ({ cik, industry } = {}) => industry === "Managed Health Care" || Number(cik) === CVS;

export const FINANCIAL_BUSINESS = new Set(["Banks", "Insurance", "Capital Markets", "Consumer Finance & Lending", "Diversified Financials", "Business Development Companies", "REITs", "Financial Data & Exchanges"]);
