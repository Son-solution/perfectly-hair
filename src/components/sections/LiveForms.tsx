import type { ComponentProps } from "react";
import { ApplicationForm } from "@/components/forms/ApplicationForm";
import { CallbackForm } from "@/components/forms/CallbackForm";
import { getBookingPrivacyVersion, getPublicCareerState } from "@/features/recruitment/public";

/**
 * Request-time wrappers (rendered inside <Suspense>): they read the public form state with the
 * anonymous key. A form becomes active only when BOTH the Turnstile site key and the
 * privacy-notice version (set by the owner in the database) exist.
 */
const siteKey = () => process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || null;

export async function LiveApplicationForm(props: Omit<ComponentProps<typeof ApplicationForm>, "career" | "turnstileSiteKey">) {
  const career = await getPublicCareerState();
  return <ApplicationForm {...props} career={career} turnstileSiteKey={siteKey()} />;
}

export async function LiveCallbackForm(props: Omit<ComponentProps<typeof CallbackForm>, "turnstileSiteKey">) {
  const privacyVersion = await getBookingPrivacyVersion();
  return <CallbackForm {...props} turnstileSiteKey={privacyVersion ? siteKey() : null} />;
}
