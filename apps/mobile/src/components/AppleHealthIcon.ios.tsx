import { Image } from "react-native";

/** Apple's own artwork, only scaled. See the usage rules in BrandLogo.tsx. */
export function AppleHealthIcon({ size }: { size: number }) {
  return (
    <Image
      source={require("../../assets/brands/apple-health.png")}
      style={{ width: size, height: size }}
    />
  );
}
