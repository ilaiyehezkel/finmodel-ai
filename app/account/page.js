import { redirect } from "next/navigation";
import { getSupabaseServerClient } from "../../lib/supabase/server";
import { displayName, avatarUrl } from "../../lib/supabase/auth";
import DeleteAccount from "./DeleteAccount";
import SiteFooter from "../SiteFooter";
import SiteHeader from "../components/SiteHeader";

export const metadata = { title: "Account · FinModel AI" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/");

  const name = displayName(user);
  const avatar = avatarUrl(user);

  return (
    <div className="account-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />

      <main className="account-main">
        <h1 className="account-title">Account</h1>

        <section className="account-card">
          <div className="account-profile">
            {avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="user-avatar user-avatar--lg" src={avatar} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="user-avatar user-avatar--lg user-avatar--fallback">{name.charAt(0).toUpperCase()}</span>
            )}
            <div>
              <div className="account-name">{name}</div>
              <div className="account-email">{user.email}</div>
              <div className="account-meta">Signed in with Google</div>
            </div>
          </div>
        </section>

        <section className="account-card account-card--danger">
          <h2 className="account-section-title">Delete my account</h2>
          <p className="account-text">
            This permanently deletes your profile, all conversations and messages, saved valuations, usage history, problem reports,
            any files you have stored, saved AI answers made from your messages, your email updates signup and your early access entry. This cannot be undone.
          </p>
          <DeleteAccount />
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
