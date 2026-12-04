// @ts-check
const { withDangerousMod } = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

// Xcode 27 rejects any pod whose IPHONEOS_DEPLOYMENT_TARGET is below
// 15.0. Several transitive pods (RevenueCat 13.0, Sentry 11.0,
// SDWebImage 9.0, PromisesSwift 9.0, GoogleUtilities 12.0,
// PurchasesHybridCommon 13.0, RNCAsyncStorage 9.0, plus resource
// bundle targets ending in _Privacy / _resources) still declare a
// lower minimum in their podspecs. `expo-build-properties` sets the
// top-level platform correctly but react_native_post_install only
// rewrites RN-family pods — third-party pods and resource bundles
// stay at their declared floor and fail the archive.
//
// Patches the Podfile's post_install block to iterate every target
// (pod targets + their resource bundles) and raise the setting to the
// Podfile.properties.json value (or 15.1 as fallback).

const MARKER = "pod-deployment-target-15.1";
const TARGET = "15.1";

function rubyPatch(installerVar) {
  return [
    "",
    `    # === ${MARKER}: raise every pod target to iOS ${TARGET} ===`,
    `    ${installerVar}.pods_project.targets.each do |t|`,
    "      t.build_configurations.each do |bc|",
    "        current = bc.build_settings['IPHONEOS_DEPLOYMENT_TARGET']",
    `        if current.nil? || Gem::Version.new(current.to_s) < Gem::Version.new('${TARGET}')`,
    `          bc.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${TARGET}'`,
    "        end",
    "      end",
    "    end",
    `    Pod::UI.puts '[${MARKER}] forced all pod targets to iOS ${TARGET}'`,
  ].join("\n");
}

module.exports = function withPodDeploymentTarget(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const podfilePath = path.join(
        cfg.modRequest.platformProjectRoot,
        "Podfile"
      );
      let contents = fs.readFileSync(podfilePath, "utf8");

      if (contents.includes(MARKER)) return cfg;

      const match = contents.match(/post_install do \|(\w+)\|/);
      if (!match) {
        throw new Error(
          `[${MARKER}] No "post_install do |installer|" block found in Podfile.`
        );
      }

      const installerVar = match[1];
      contents = contents.replace(
        match[0],
        `${match[0]}\n${rubyPatch(installerVar)}`
      );

      fs.writeFileSync(podfilePath, contents);
      return cfg;
    },
  ]);
};
