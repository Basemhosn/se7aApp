import { Wordmark } from "@/components/Wordmark";

export const metadata = { title: "Privacy Policy — SE7A" };

export default function Privacy() {
  return (
    <div className="shell">
      <nav className="nav">
        <a href="/" style={{ textDecoration: "none", color: "inherit" }}>
          <Wordmark />
        </a>
      </nav>
      <main className="prose">
        <h1>Privacy Policy</h1>
        <div className="updated">LAST UPDATED: JANUARY 2027</div>

        <p>
          SE7A (&quot;we&quot;, &quot;us&quot;) is an AI food and fitness application operated from Dubai,
          United Arab Emirates. This policy explains what we collect, why, and what control
          you have. The short version: <strong>we collect the minimum needed to coach you,
          we don&apos;t sell your data, and you can delete everything at any time.</strong>
        </p>

        <h2>What we collect</h2>
        <ul>
          <li><strong>Account data:</strong> email address and authentication identifiers.</li>
          <li>
            <strong>Profile data you provide:</strong> name, date of birth, sex, height,
            weight, activity level, fitness goal, and optional details such as injuries,
            equipment, Ramadan settings and how you heard about us.
          </li>
          <li>
            <strong>Logs you create:</strong> meals, nutrition estimates, water, fasting,
            weight and body measurements, workouts, your messages with the AI coach and,
            if you turn it on, menstrual cycle dates.
          </li>
          <li>
            <strong>Health data you connect:</strong> described in the next section.
          </li>
          <li>
            <strong>Voice logs:</strong> the audio is sent for transcription when you tap
            record. We keep the meals you log from it, not the recording.
          </li>
          <li>
            <strong>Photos you choose to submit:</strong> menu photos and food photos for
            analysis. Physique photos used for AI body-composition analysis are processed and{" "}
            <strong>not stored</strong>. Progress photos you save yourself to track change
            over time are stored privately in your account, visible only to you via
            short-lived signed links, and deletable at any time.
          </li>
          <li>
            <strong>Device and usage data:</strong> your push notification token,
            subscription status, app events and crash reports.
          </li>
          <li><strong>Waitlist:</strong> email address only, used to invite you to the beta.</li>
        </ul>

        <h2>Apple Health and other health data</h2>
        <p>
          Connecting a health source is optional. SE7A reads data only after you allow it,
          and you choose which types to share.
        </p>
        <ul>
          <li>
            <strong>What we read from Apple Health (HealthKit):</strong> weight, body-fat
            percentage, steps, active energy, walking, running and cycling distance, heart
            rate, workouts and sleep. On Android, we read the same types of data from
            Health Connect.
          </li>
          <li>
            <strong>What we save to Apple Health:</strong> the weigh-ins you log in SE7A,
            if you allow it.
          </li>
          <li>
            <strong>Whoop, Oura and Ultrahuman:</strong> if you connect one, we receive the
            data it provides, such as workouts, daily activity, sleep, recovery scores,
            heart rate variability, resting heart rate and, from Ultrahuman, glucose.
          </li>
          <li>
            <strong>How we use it:</strong> to show your activity, sleep and weight, work
            out your calorie balance and trends, and personalise your coaching and weekly
            summaries. We store a copy in your SE7A account to do this.
          </li>
          <li>
            <strong>Who receives it:</strong> our hosting providers, Supabase and Vercel,
            and, when you use the AI coach, reports or weekly summary, our AI provider
            Anthropic, which receives the parts needed to answer you, such as recent
            weight, sleep, recovery, activity and workouts. Cycle information goes to the AI
            coach only if you turn on sharing it with the coach.
          </li>
          <li>
            <strong>What we never do:</strong> we do not use health data for advertising,
            marketing or data mining, we do not sell it, and we do not send data from Apple
            Health to our analytics or crash reporting providers.
          </li>
          <li>
            <strong>Your control:</strong> you can turn off access at any time in iOS
            Settings {"\u2192"} Privacy &amp; Security {"\u2192"} Health {"\u2192"} SE7A, or
            disconnect a service in the app. That stops new data. Data already
            imported stays in your SE7A account until you delete your account or ask us
            to delete it. Your records in Apple Health are not affected.
          </li>
        </ul>

        <h2>AI processing</h2>
        <p>
          When you use an AI feature, the photo, message or text you submit and the
          relevant context from your profile, logs and connected health data are sent from
          our server to AI providers to generate plans, answer you, read menus, and
          estimate nutrition. The latest version of the app asks for your permission
          before sending anything to an AI provider. You can change your choice at any time
          in Settings, under AI data sharing. Our primary provider is{" "}
          <strong>Anthropic</strong>. If it is temporarily unavailable,
          photo scans fail over to <strong>OpenAI</strong> or <strong>Google</strong> so
          the feature stays reliable. All AI providers are contractually prohibited from
          training on our users&apos; requests per their enterprise API terms. Nutrition
          and fitness outputs are <strong>estimates, not medical advice</strong>{" "}
          {"\u2014"} consult a qualified professional before significant changes to diet or
          exercise.
        </p>

        <h2>What we don&apos;t do</h2>
        <ul>
          <li>We do not sell or rent your personal data.</li>
          <li>We do not run third-party advertising or tracking in the app.</li>
          <li>
            We do not store physique photos used for AI body-composition analysis.
            Only progress photos you explicitly save to your own timeline are stored,
            and you can delete them at any time.
          </li>
        </ul>

        <h2>Storage &amp; security</h2>
        <p>
          Data is stored with Supabase (hosted Postgres) with row-level security so that your
          records are accessible only to your authenticated account. Photos you log are kept
          in private storage accessible only via short-lived signed links tied to your account.
        </p>

        <h2>Service providers</h2>
        <p>
          To run SE7A reliably we rely on a small, named set of service providers. We disclose
          each one here so you know exactly who touches your data:
        </p>
        <ul>
          <li>
            <strong>Supabase</strong> {"—"} authentication and database. Receives your
            email, user identifier, profile, the logs you create, the photos you save and
            the health data you connect.
          </li>
          <li>
            <strong>Anthropic</strong> {"—"} primary AI provider for vision and text
            analysis. Receives the photo, message and relevant context for the specific
            request, which can include the profile, log and health data described above. Does not use requests for model training per our API terms.
          </li>
          <li>
            <strong>OpenAI</strong> {"—"} used in two cases: voice-log transcription
            (receives the audio clip only when you tap record on the voice-log screen),
            and as a scan vision fallback when the primary provider is temporarily
            unavailable (receives the same scan photo and context that would have gone
            to the primary). Does not use API requests for model training per OpenAI&apos;s
            API data policy.
          </li>
          <li>
            <strong>Google</strong> {"—"} secondary scan vision fallback used when both
            the primary provider and OpenAI are temporarily unavailable. Receives the
            same scan photo and context that would have gone to the primary provider.
            Does not use paid API requests for model training per Google&apos;s API
            terms.
          </li>
          <li>
            <strong>RevenueCat</strong> {"—"} subscription processing. Receives
            Apple-provided transaction identifiers and your SE7A user identifier so Pro
            entitlement stays in sync.
          </li>
          <li>
            <strong>PostHog</strong> {"—"} product analytics. Receives your user
            identifier and event names (e.g. &ldquo;scan_completed&rdquo;,
            &ldquo;meal_logged&rdquo;), and the sex, fitness goal and activity level you
            choose during setup. We do not send PostHog your meal content, photos,
            weight, connected health data, or chat messages. Session replay is disabled.
          </li>
          <li>
            <strong>Sentry</strong> {"—"} crash and error reporting. Receives
            stack traces, device info, and your user identifier so we can diagnose
            production bugs. We do not send Sentry your meal content, photos, connected
            health data, or chat transcripts.
          </li>
          <li>
            <strong>Expo / Apple Push Notification Service</strong> {"—"} delivers push
            notifications to your device. Receives your device&apos;s push token and the
            notification contents.
          </li>
          <li>
            <strong>Vercel</strong> {"—"} hosts the SE7A API and website, and routes
            AI requests between our server and the AI providers above under a
            zero-data-retention policy. Does not retain your application data.
          </li>
          <li>
            <strong>Lookup services</strong> {"\u2014"} Open Food Facts receives the barcode
            you scan, TheMealDB receives dish names to find pictures, and AlAdhan receives
            the city you choose for prayer times. They do not receive your name or account.
          </li>
        </ul>

        <h2>Retention &amp; deletion</h2>
        <p>
          Your data is retained while your account is active. You can delete your account from
          within the app at any time, which permanently removes your profile, logs, check-ins,
          plans, stored photos, and imported health data. Waitlist emails are deleted after launch invitations
          conclude, or earlier on request.
        </p>

        <h2>Your rights</h2>
        <p>
          In line with the UAE Personal Data Protection Law and applicable regional laws, you
          may request access to, correction of, or deletion of your personal data at any time
          by emailing <a href="mailto:privacy@se7a.app">privacy@se7a.app</a>.
        </p>

        <h2>Children</h2>
        <p>SE7A is not intended for use by anyone under 16, and we do not knowingly collect their data.</p>

        <h2>Changes</h2>
        <p>
          We&apos;ll post any changes to this policy on this page and update the date above.
          Material changes will be announced in the app.
        </p>
      </main>
    </div>
  );
}
