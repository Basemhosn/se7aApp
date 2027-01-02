import { StyleSheet, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { AppleHealthIcon } from "@/components/AppleHealthIcon";

// Official partner artwork. Don't redraw, recolor, crop or add effects:
// - Apple Health: no circular mask, border or shadow, never a button, never
//   smaller than the other logos, always next to the words "Apple Health".
//   https://developer.apple.com/design/human-interface-guidelines/healthkit
// - WHOOP: outlined puck, white on dark, at least 30 wide.
//   https://developer.whoop.com/docs/developing/design-guidelines
// - Oura: wordmark only (there is no approved symbol), white on dark, at
//   least 50 wide, clear space of one "O" (about 13 at this size).
//   https://static.ouraring.com/pdfs/Oura_BrandGuidelines_v1.pdf

/** Every logo sits in a slot this wide so the row titles line up. */
export const BRAND_LOGO_WIDTH = 52;
const LOGO_HEIGHT = 40;
const WHOOP_SIZE = 36;
const OURA_RATIO = 131.92 / 41.04;

const WHOOP_PUCK_WHITE = `<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" clip-rule="evenodd" d="M15 28.5C22.4558 28.5 28.5 22.4558 28.5 15C28.5 7.54416 22.4558 1.5 15 1.5C7.54416 1.5 1.5 7.54416 1.5 15C1.5 22.4558 7.54416 28.5 15 28.5ZM15 30C23.2843 30 30 23.2843 30 15C30 6.71573 23.2843 0 15 0C6.71573 0 0 6.71573 0 15C0 23.2843 6.71573 30 15 30Z" fill="white"/>
<path d="M6 9.5L8.55057 17.3372H10.1478L7.59855 9.5H6Z" fill="white"/>
<path d="M22.4015 9.50004L19.1006 19.6442L17.3481 14.2602H15.7509L18.3015 22.1H19.9L24 9.50004H22.4015Z" fill="white"/>
<path d="M10.1 22.1L14.2014 9.50004H15.7986L11.6986 22.1H10.1Z" fill="white"/>
<path d="M29.5 29C29.5 28.4434 29.0566 28 28.5 28C27.9481 28 27.5 28.4434 27.5 29C27.5 29.5519 27.9481 30 28.5 30C29.0566 30 29.5 29.5519 29.5 29ZM29.3491 29C29.3491 29.467 28.9717 29.8491 28.5 29.8491C28.0283 29.8491 27.6509 29.467 27.6509 29C27.6509 28.5236 28.0283 28.1509 28.5 28.1509C28.9717 28.1509 29.3491 28.5236 29.3491 29ZM28.9717 29.5755L28.6651 29.1179C28.7311 29.1179 28.9575 29.033 28.9575 28.7783C28.9575 28.566 28.7783 28.4292 28.5849 28.4292H28.1179V29.5755H28.2783V29.1226H28.4764L28.7736 29.5755H28.9717ZM28.7925 28.7783C28.7925 28.8962 28.684 28.9764 28.5849 28.9764H28.2783V28.5708H28.5849C28.684 28.5708 28.7925 28.6509 28.7925 28.7783Z" fill="white"/>
</svg>`;

const OURA_WORDMARK_WHITE = `<svg viewBox="0 0 131.92 41.04" fill="white" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" d="M25.31 -0L8.44 -0L8.44 3.64L25.31 3.64Z"/>
<path fill-rule="evenodd" d="M33.75 24.16L33.31 20.29L32.04 16.74L30.11 13.72L30.11 24.16L29.64 27.67L28.3 30.83L26.23 33.51L23.55 35.59L20.39 36.92L16.88 37.39L13.36 36.92L10.2 35.59L7.52 33.51L5.45 30.83L4.11 27.67L3.64 24.16L4.11 20.64L5.45 17.48L7.52 14.8L10.2 12.73L13.36 11.39L16.88 10.92L20.39 11.39L23.55 12.73L26.23 14.8L28.3 17.48L29.64 20.64L30.11 24.16L30.11 13.72L30.04 13.61L27.43 10.99L27.31 10.92L24.29 9L20.74 7.73L16.88 7.28L13.01 7.73L9.46 9L6.33 10.99L3.71 13.61L1.72 16.74L0.45 20.29L0 24.16L0.45 28.02L1.72 31.57L3.71 34.71L6.33 37.32L9.46 39.32L13.01 40.59L16.88 41.03L20.74 40.59L24.29 39.32L27.32 37.39L27.43 37.32L30.04 34.71L32.04 31.57L33.31 28.02Z"/>
<path fill-rule="evenodd" d="M66.56 7.89L62.92 7.89L62.92 25.95L62.39 29.73L60.89 32.89L58.55 35.3L55.48 36.85L51.81 37.39L48.55 36.96L45.5 35.63L42.95 33.37L41.2 30.16L40.55 25.95L40.55 7.89L36.91 7.89L36.91 26.19L37.27 29.77L38.32 32.96L40.01 35.7L42.26 37.94L45.02 39.62L48.22 40.67L51.81 41.03L55.36 40.67L58.53 39.62L61.26 37.94L63.49 35.7L65.16 32.96L66.2 29.77L66.56 26.19Z"/>
<path fill-rule="evenodd" d="M97.23 40.42L89.43 26.35L89.26 26.03L89.46 25.98L92.21 24.7L93.84 23.15L94.31 22.69L95.66 20.11L96.13 17.09L95.36 13.34L93.67 11.04L93.21 10.43L92.58 10.08L92.58 17.09L92.07 19.57L90.64 21.48L88.43 22.71L85.55 23.15L73.75 23.15L73.75 11.04L85.55 11.04L88.43 11.48L90.64 12.71L92.07 14.62L92.58 17.09L92.58 10.08L89.87 8.56L85.55 7.89L70.2 7.89L70.2 40.42L73.75 40.42L73.75 26.35L85.75 26.35L93.4 40.42Z"/>
<path fill-rule="evenodd" d="M131.92 40.42L128.11 32.09L126.66 28.93L123.07 21.06L123.07 28.93L107.66 28.93L115.39 12.14L123.07 28.93L123.07 21.06L118.98 12.14L117.05 7.89L113.68 7.89L98.8 40.42L102.61 40.42L106.29 32.09L124.43 32.09L128.11 40.42Z"/>
</svg>`;

/** Decorative: the brand name is always written next to the logo. */
export function BrandLogo({ brand }: { brand: "appleHealth" | "whoop" | "oura" }) {
  return (
    <View
      style={styles.slot}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {brand === "appleHealth" ? (
        <AppleHealthIcon size={LOGO_HEIGHT} />
      ) : brand === "whoop" ? (
        <SvgXml xml={WHOOP_PUCK_WHITE} width={WHOOP_SIZE} height={WHOOP_SIZE} />
      ) : (
        <SvgXml
          xml={OURA_WORDMARK_WHITE}
          width={BRAND_LOGO_WIDTH}
          height={BRAND_LOGO_WIDTH / OURA_RATIO}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  slot: {
    width: BRAND_LOGO_WIDTH,
    height: LOGO_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
});
