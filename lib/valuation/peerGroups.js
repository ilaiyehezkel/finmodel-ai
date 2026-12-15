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
    id: "warehouse",
    name: "Warehouse clubs and discount stores",
    reason: "Warehouse clubs and large discount stores offer groceries and general merchandise at thin margins on very high volume, so they're compared with each other rather than with all consumer staples companies.",
    industries: [],
    tickers: ["COST", "BJ", "PSMT", "WMT", "TGT", "DG", "DLTR"],
  },
  {
    id: "software",
    name: "Software companies",
    reason: "Companies whose business is software and cloud software services, without the IT consulting firms, internet media, games, payments and data providers that share their SEC industry codes.",
    industries: [],
    tickers: [
      "MSFT", "ORCL", "CRM", "ADBE", "NOW", "INTU", "WDAY", "ADSK", "SNPS", "CDNS", "PANW", "CRWD", "PLTR", "SNOW", "DDOG",
      "TEAM", "HUBS", "VEEV", "PTC", "TYL", "MDB", "NET", "ZS", "OKTA", "DT", "ESTC", "GWRE", "MANH", "NTNX", "CVLT", "DBX",
      "BOX", "DOCU", "PAYC", "PCTY", "BSY", "OTEX", "PEGA", "GEN", "TENB", "S", "RBRK", "SAIL", "GTLB", "TWLO", "ZM", "BILL",
      "WK", "APPF", "PCOR", "PATH", "TDC", "SSNC", "FIG", "SHOP", "IOT", "RNG", "FIVN", "TTAN", "KVYO", "GTM", "U", "BLKB",
      "ALRM", "CCC", "WAY", "ZETA",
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
