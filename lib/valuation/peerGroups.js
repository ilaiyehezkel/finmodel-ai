// Hand-picked peer groups for companies whose own industry is too small for
// statistics and very different from its sector. A company uses a group when
// its ticker is listed or its industry is named. Tickers not in our data are
// skipped. Keep in sync with docs/valuation.md.

export const PEER_GROUPS = [
  {
    id: "payments",
    name: "Payment networks and processors",
    reason: "Card networks, payment processors and payment platforms earn fees on transactions, which works very differently from a bank or insurer, so they're compared with each other rather than with all financial companies.",
    industries: ["Transaction & Payment Processing"],
    tickers: [
      "V", "MA", "AXP", "PYPL", "FI", "FISV", "FIS", "GPN", "CPAY", "WEX", "FOUR", "XYZ", "EEFT", "WU",
      "ACIW", "JKHY", "EVTC", "PAYO", "RPAY", "FLYW", "IMXI", "DLO", "PAGS", "STNE", "MQ", "SHFT",
    ],
  },
  {
    id: "railroads",
    name: "Freight railroads",
    reason: "Freight railroads own their track and terminals, which makes their costs, margins and capital needs unlike trucking, airlines or logistics companies, so they're compared with each other.",
    industries: [],
    tickers: ["UNP", "CSX", "NSC", "CP", "CNI"],
  },
];
