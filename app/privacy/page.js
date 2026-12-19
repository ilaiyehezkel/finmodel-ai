import LegalPage, { CONTACT_EMAIL } from "../LegalPage";
import { PRIVACY_VERSION, PRIVACY_UPDATED } from "../../lib/legal";

export const metadata = { title: "Privacy Policy · FinModel AI" };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" version={PRIVACY_VERSION} updated={PRIVACY_UPDATED}>
      <p>
        This policy explains what FinModel AI (&quot;we&quot;, &quot;us&quot;) collects when you use the service, how
        it is used, who receives it, and how you can delete it.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your Google account basics.</strong> When you sign in with Google, we receive your name, email
          address, and profile picture.
        </li>
        <li>
          <strong>Your conversations.</strong> The messages you send, the replies you receive, the model
          assumptions behind interactive models (including any edits you make in the model panel), and your
          progress through Learn mode lessons, including practice answers you enter.
        </li>
        <li>
          <strong>Saved valuations.</strong> Any valuations you save, including the ticker, method, inputs, results,
          and notes.
        </li>
        <li>
          <strong>Files you upload.</strong> Any files you store with us are kept in private storage.
        </li>
        <li>
          <strong>Usage counts.</strong> How many AI messages you send and how many automated safety checks run on
          your messages each day, so we can apply daily limits.
        </li>
        <li>
          <strong>Your agreement to our terms.</strong> Which versions of the Terms of Service and this Privacy Policy
          you agreed to, and when.
        </li>
        <li>
          <strong>Sign-in cookies.</strong> We use cookies to keep you signed in. We don&apos;t use advertising
          cookies.
        </li>
      </ul>

      <h2>How your messages are processed by AI</h2>
      <p>
        When you send a message, it is sent along with the earlier messages in that conversation to Anthropic&apos;s
        AI model (Claude) to generate a reply. For some model types (such as DCF, LBO, unit economics, and cap
        tables), the AI reads your assumptions and our own code then does the calculations. Please don&apos;t include
        sensitive personal information in your messages.
      </p>

      <h2>Who receives your data</h2>
      <p>We share data only with the service providers we need to run FinModel AI:</p>
      <ul>
        <li><strong>Anthropic</strong>, which processes your messages to generate AI replies.</li>
        <li>
          <strong>Supabase</strong>, which stores your account, conversations, saved valuations, usage counts, and
          files.
        </li>
        <li>
          <strong>Vercel</strong>, which hosts the website and handles requests to it, including technical
          information such as your IP address.
        </li>
        <li><strong>Google</strong>, which handles sign-in when you choose &quot;Sign in with Google&quot;.</li>
      </ul>
      <p>Each provider handles data under its own terms and privacy policy.</p>
      <p><strong>We do not sell your data.</strong></p>

      <h2>Who can see your data</h2>
      <p>
        Your account data is protected with access controls so that each signed-in user can only access their own
        conversations, saved valuations, usage counts, and files. Stored files are kept in private storage and are
        not publicly accessible.
      </p>

      <h2>Deleting your data</h2>
      <ul>
        <li>
          <strong>Delete a conversation</strong> from the history sidebar. This removes the conversation, all of its
          messages, and any files stored for that conversation.
        </li>
        <li>
          <strong>Delete your whole account</strong> from the Account page. This permanently removes your profile,
          all conversations and messages, saved valuations, usage counts, all of your stored files, and your sign-in
          account.
        </li>
      </ul>
      <p>
        Deletion happens right away in our database and file storage and cannot be undone. Our providers may keep
        backup copies for a limited time under their own policies.
      </p>

      <h2 id="email-updates">Email updates list</h2>
      <p>
        You can join our email updates list from the home page without creating an account. This list is separate
        from your account, and joining it is optional.
      </p>
      <ul>
        <li>
          <strong>What we store.</strong> Your email address, the date and time you signed up, and which page the
          signup form was on.
        </li>
        <li>
          <strong>Why.</strong> Only to email you FinModel updates, such as when a new feature launches. We don&apos;t
          use the list for anything else, and we don&apos;t sell or share it. It is stored with Supabase and can only
          be read by us, not from the website.
        </li>
        <li>
          <strong>Unsubscribing or removal.</strong> Use the unsubscribe link in any update email, or email us at{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we will delete your address from the list.
          Deleting your account doesn&apos;t remove you from this list, because the two are kept separately; ask us
          and we will remove it.
        </li>
      </ul>

      <h2>Age requirements</h2>
      <p>
        FinModel AI is for people aged 13 and older. If you are under 18, you need a parent&apos;s or guardian&apos;s
        permission to use it. If you believe a child under 13 has created an account, contact us and we will delete
        it.
      </p>

      <h2>Agreeing to these terms</h2>
      <p>
        The first time you run a valuation method or send a modeling message, we ask you to agree to the Terms of
        Service and this Privacy Policy. We store the version number of each document you agreed to and the date and time you
        agreed, on your profile. This record is deleted with your account.
      </p>

      <h2>Changes to this policy</h2>
      <p>
        Each version of this policy and of the Terms of Service has a version number, shown at the top of the page.
        For small fixes we update the date only. When we make a change you need to agree to, we raise the version
        number, and the next time you visit we ask you to read the new version and agree again before you continue.
      </p>

      <h2 id="contact">Contact</h2>
      <p>Questions about privacy? Email us at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.</p>
    </LegalPage>
  );
}
