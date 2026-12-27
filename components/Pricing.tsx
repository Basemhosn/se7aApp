/**
 * Pricing tier cards — Free / Pro Monthly / Pro Annual. Everything Pro
 * is now one bundle; the 90-Day Plan was folded in rather than sold
 * separately so we're not fragmenting the upsell path.
 *
 * Every Pro plan includes a 3-day free trial (configured in ASC as a
 * subscription Introductory Offer). Prices here are hardcoded to match
 * ASC — the mobile paywall reads live from StoreKit via RevenueCat.
 */
export function Pricing() {
  return (
    <section className="pricing-band">
      <div className="pricing-header">
        <div className="feature-num">PRICING</div>
        <h2>
          Simple.{" "}
          <span className="gold">Free forever, or go Pro.</span>
        </h2>
        <p className="pricing-sub">
          Every Pro plan starts with a 3-day free trial. Cancel anytime.
        </p>
      </div>

      <div className="pricing-grid">
        {/* FREE */}
        <div className="price-card">
          <div className="price-tier">FREE</div>
          <div className="price-value">
            0 <span className="price-unit">AED</span>
          </div>
          <div className="price-sub">Forever</div>
          <ul className="price-list">
            <li>Ring, log, macros, calendar</li>
            <li>5 scans / day (plate, menu, barcode, manual)</li>
            <li>Weight, streaks, wrapped, achievements</li>
            <li>Bilingual EN + AR, Ramadan mode</li>
            <li>One-time body composition scan</li>
          </ul>
        </div>

        {/* PRO MONTHLY */}
        <div className="price-card">
          <div className="price-tier">PRO · MONTHLY</div>
          <div className="price-value">
            9.99 <span className="price-unit">AED / mo</span>
          </div>
          <div className="price-sub">3-day free trial · cancel anytime</div>
          <ul className="price-list">
            <li>Everything in Free</li>
            <li><strong>Unlimited scans</strong></li>
            <li>7-day meal plans + auto grocery list</li>
            <li>AI Coach chat that reads your logs</li>
            <li>Menu scan + unlimited body composition scans</li>
            <li>All workout programs</li>
            <li>One 90-Day Plan per quarter, included</li>
          </ul>
        </div>

        {/* PRO ANNUAL — featured */}
        <div className="price-card price-featured">
          <div className="price-ribbon">SAVE 17%</div>
          <div className="price-tier">PRO · ANNUAL</div>
          <div className="price-value">
            99.99 <span className="price-unit">AED / yr</span>
          </div>
          <div className="price-sub">8.33 AED / mo · 3-day free trial</div>
          <ul className="price-list">
            <li>Everything in Pro Monthly</li>
            <li>Priority coach responses</li>
            <li>Best value for someone committing to a cut / recomp</li>
          </ul>
        </div>
      </div>
    </section>
  );
}
