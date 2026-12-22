# Sourced by scripts/android.sh of both apps: signs the release build with the key in the environment, for AAB=1 (Play
# bundles) the upload key that tools/emu-tour/build-apks.sh mounts, for the APKs on GitHub releases the sideload key
# (.github/workflows/release.yml). (ANDROID_UPLOAD_STORE_FILE, ANDROID_UPLOAD_STORE_PASSWORD, ANDROID_UPLOAD_KEY_ALIAS,
# ANDROID_UPLOAD_KEY_PASSWORD, read by Gradle from the environment, so no password lands on a command line or in a
# file), then checks the result.

# Points the generated android/app/build.gradle's release build at an "upload" signingConfig.
upload_signing() {
  [ -n "${ANDROID_UPLOAD_STORE_FILE:-}" ] && [ -f "$ANDROID_UPLOAD_STORE_FILE" ] || { echo "no signing key at ANDROID_UPLOAD_STORE_FILE" >&2; exit 1; }
  g=android/app/build.gradle
  sed -i -e 's#^\( *\)signingConfigs {#&\n\1    upload { storeFile file(System.getenv("ANDROID_UPLOAD_STORE_FILE")); storePassword System.getenv("ANDROID_UPLOAD_STORE_PASSWORD"); keyAlias System.getenv("ANDROID_UPLOAD_KEY_ALIAS"); keyPassword System.getenv("ANDROID_UPLOAD_KEY_PASSWORD") }#' \
    -e '/^ *release {/,/^ *}/s#signingConfig signingConfigs.debug#signingConfig signingConfigs.upload#' "$g"
  [ "$(grep -c 'signingConfigs.upload\|^ *upload { storeFile' "$g")" = 2 ] || { echo "$g: the template's signing block changed" >&2; exit 1; }
}

# check_apk <apk>: signed with that key, not with the public debug key.
check_apk() {
  certs=$("$(dirname "$aapt2")/apksigner" verify --print-certs "$1") || { echo "$1: not signed" >&2; exit 1; }
  ! echo "$certs" | grep -q 'CN=Android Debug' || { echo "$1: debug-signed" >&2; exit 1; }
}

# check_aab <aab> <tv 0|1> <versionCode>: not debug-signed, the expected versionCode, leanback only in the TV build, which needs no portrait screen.
check_aab() {
  keytool -printcert -jarfile "$1" | grep -q 'Owner:' || { echo "$1: not signed" >&2; exit 1; }
  ! keytool -printcert -jarfile "$1" | grep -q 'CN=Android Debug' || { echo "$1: debug-signed" >&2; exit 1; }
  # aapt2 cannot read a bundle; its manifest is protobuf, whose attribute values are plain strings.
  m=$(unzip -p "$1" base/manifest/AndroidManifest.xml | tr -cs '[:print:]' '\n')
  echo "$m" | grep -qx "$3\"\\?" || { echo "$1: versionCode is not $3" >&2; exit 1; }
  if [ "$2" = 1 ]; then
    echo "$m" | grep -q LEANBACK_LAUNCHER || { echo "$1: no leanback launcher entry" >&2; exit 1; }
    # Implied by the QR scanner's portrait activities unless declared not required; Play then offers it to no TV.
    echo "$m" | grep -A4 'android.hardware.screen.portrait' | grep -q false || { echo "$1: requires a portrait screen" >&2; exit 1; }
  elif echo "$m" | grep -q LEANBACK_LAUNCHER; then
    echo "$1: phone build has a leanback launcher entry" >&2; exit 1
  fi
  echo "$1: $(wc -c <"$1") bytes, versionCode $3, abis $abis"
}
