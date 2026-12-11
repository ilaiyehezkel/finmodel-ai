import LegalPage, { CONTACT_EMAIL } from "../LegalPage";
import { TERMS_VERSION, TERMS_UPDATED } from "../../lib/legal";

export const metadata = { title: "Terms of Service · FinModel AI" };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" version={TERMS_VERSION} updated={TERMS_UPDATED}>
      <p>
        By using FinModel AI, you agree to these terms. You can browse without agreeing; the first time you run a
        valuation method or send a modeling message, and again whenever this document or the Privacy Policy gets a
        new version number, we ask you to confirm that you agree before you continue.
      </p>

      <h2>An educational tool</h2>
      <p>
        FinModel AI is an educational tool for learning about and experimenting with financial models. It is{" "}
        <strong>not financial, investment, tax, legal, or accounting advice</strong>, and nothing it produces is a
        recommendation to buy, sell, or hold any security or to make any financial decision.
      </p>

      <h2>Outputs may contain errors</h2>
      <p>
        Replies and models are generated with the help of AI and may be incomplete, out of date, or wrong. That
        includes the assumptions the AI picks, even where our code does the calculations. Always check the inputs
        and results yourself before relying on them.
      </p>

      <h2>Your decisions are your own</h2>
      <p>
        You are responsible for your own decisions and for how you use anything FinModel AI produces. For real
        financial decisions, talk to a qualified professional.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>You must be 13 or older. If you are under 18, you need a parent&apos;s or guardian&apos;s permission.</li>
        <li>Each account has a daily limit on AI messages.</li>
        <li>You can delete your conversations or your whole account at any time.</li>
        <li>Don&apos;t misuse the service, for example by trying to access other people&apos;s data.</li>
      </ul>

      <h2>No warranty</h2>
      <p>
        FinModel AI is provided &quot;as is&quot;, without warranties of any kind. We may change or stop the service
        at any time.
      </p>

      <h2>Privacy</h2>
      <p>
        See our <a href="/privacy">Privacy Policy</a> for what we collect and how you can delete it.
      </p>

      <h2>Contact</h2>
      <p>Questions? Email us at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.</p>
    </LegalPage>
  );
}
