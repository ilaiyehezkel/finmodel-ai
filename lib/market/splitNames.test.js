import test from "node:test";
import assert from "node:assert/strict";
import { joinedName } from "./splitNames.js";
import { dealName, storedDealName } from "./deals.js";
import { memberLabel, parseLabels } from "../valuation/segments.js";

test("names split at a capital are put back together", () => {
  for (const [from, to] of [
    ["Linked in corporation", "LinkedIn"], ["I phone", "iPhone"], ["I pad", "iPad"], ["Med tech", "MedTech"], ["Mc lane company", "McLane"], ["Top Build", "TopBuild"],
    ["Microsoft three six five consumer products and cloud services", "Microsoft 365 consumer products and cloud services"], ["Walmart&#160;U.S.", "Walmart U.S."],
    ["Pilot travel centers llc", "Pilot Travel Centers"],
  ]) assert.equal(joinedName(from), to);
  for (const same of ["Market data", "Server products and cloud services", "Payment network", "Food and Sundries", "Micro Bird", "Berry Global Group", "All other", "AWS"]) assert.equal(joinedName(same), same);
});

test("the same when a filing is read", () => {
  assert.equal(memberLabel("msft:LinkedInCorporationMember"), "LinkedIn");
  assert.equal(memberLabel("aapl:IPhoneMember"), "iPhone");
  assert.equal(memberLabel("cme:MarketDataMember"), "Market data");
  assert.equal(dealName("TopBuildCorpMember"), "TopBuild");
  assert.equal(dealName("BerryGlobalGroupIncMember"), "Berry Global Group");
  assert.equal(storedDealName("Fair Value Of Common Stock"), null);
  const xml = '<link:loc xlink:href="a.xsd#wmt_WalmartUSMember" xlink:label="l"/><link:label xlink:label="t" xlink:role="http://www.xbrl.org/2003/role/label">Walmart&#160;U.S. [Member]</link:label><link:labelArc xlink:from="l" xlink:to="t"/>';
  assert.equal(parseLabels(xml).get("wmt:WalmartUSMember"), "Walmart U.S.");
});
