#!/usr/bin/env bash
set -euo pipefail

# Builds and publishes the self-contained Chromium + Fonts Lambda Layer:
#   - /opt/nodejs/node_modules/@sparticuz/chromium (+ runtime deps tar-fs, follow-redirects)
#   - /opt/fonts/*.ttf (Arimo, Tinos, Gelasio, Carlito, Inter) + fonts.conf
#
# Usage:
#   bash scripts/build-chromium-layer.sh          # build, upload to S3, and publish layer
#   bash scripts/build-chromium-layer.sh --local  # build zip only (no AWS upload/publish)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
WORK_DIR="/tmp/chromium-layer-build"
ZIP_PATH="${WORK_DIR}/chromium-layer.zip"

LAYER_NAME="${LAYER_NAME:-chromium-sparticuz}"
AWS_REGION="${AWS_REGION:-ap-south-1}"
AWS_PROFILE="${AWS_PROFILE:-personal}"
S3_BUCKET="${S3_BUCKET:-serverless-framework-deployments-ap-south-1-164cd7af-37c8}"
S3_KEY="${S3_KEY:-lambda-layers/chromium-layer.zip}"

LOCAL_ONLY=false
if [[ "${1:-}" == "--local" ]]; then
  LOCAL_ONLY=true
fi

# Read the exact @sparticuz/chromium version from backend package.json
CHROMIUM_VERSION="$(node -p "require('${BACKEND_DIR}/package.json').dependencies['@sparticuz/chromium']")"
echo "==> Building layer for @sparticuz/chromium@${CHROMIUM_VERSION}"

rm -rf "${WORK_DIR}"
mkdir -p "${WORK_DIR}/nodejs" "${WORK_DIR}/fonts"

# 1. Install @sparticuz/chromium with all production runtime dependencies
echo "==> Installing @sparticuz/chromium and runtime dependencies..."
cat > "${WORK_DIR}/nodejs/package.json" <<EOF
{
  "name": "chromium-sparticuz-layer",
  "version": "1.0.0",
  "private": true,
  "dependencies": {
    "@sparticuz/chromium": "${CHROMIUM_VERSION}"
  }
}
EOF

(cd "${WORK_DIR}/nodejs" && npm install --omit=dev --no-audit --no-fund --silent)
rm -f "${WORK_DIR}/nodejs/package.json" "${WORK_DIR}/nodejs/package-lock.json"

# 2. Download metrically-compatible open-source TTF fonts (Arimo, Tinos, Gelasio, Carlito, Inter)
echo "==> Downloading TTF fonts into /opt/fonts..."
GOOGLE_FONTS_URL="https://fonts.googleapis.com/css2?family=Arimo:ital,wght@0,400;0,700;1,400;1,700&family=Tinos:ital,wght@0,400;0,700;1,400;1,700&family=Gelasio:ital,wght@0,400;0,700;1,400;1,700&family=Carlito:ital,wght@0,400;0,700;1,400;1,700&family=Inter:wght@300;400;500;600;700&display=swap"

node -e '
const https = require("https");
const fs = require("fs");
const path = require("path");

const cssUrl = process.argv[1];
const fontsDir = process.argv[2];

function fetchText(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve(data));
    }).on("error", reject);
  });
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on("finish", () => out.close(resolve));
      out.on("error", reject);
    }).on("error", reject);
  });
}

(async () => {
  const css = await fetchText(cssUrl);
  const blocks = css.match(/@font-face\s*\{[^}]+\}/g) || [];
  if (blocks.length === 0) throw new Error("No @font-face blocks returned by Google Fonts");

  for (const block of blocks) {
    const family = (block.match(/font-family:\s*'\''([^'\'']+)'\''/) || [])[1];
    const style = (block.match(/font-style:\s*([^;]+)/) || [])[1];
    const weight = (block.match(/font-weight:\s*([^;]+)/) || [])[1];
    const url = (block.match(/url\((https:\/\/[^)]+\.ttf)\)/) || [])[1];
    if (!family || !url) continue;

    const safeName = `${family.replace(/\s+/g, "_")}-${weight}-${style}.ttf`;
    const dest = path.join(fontsDir, safeName);
    await downloadFile(url, dest);
    console.log(`    Downloaded ${safeName}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
' "${GOOGLE_FONTS_URL}" "${WORK_DIR}/fonts"

# 3. Generate fontconfig configuration mapping OS font names -> bundled metric-compatible fonts
cat > "${WORK_DIR}/fonts/fonts.conf" <<'EOF'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/opt/fonts</dir>
  <dir>/tmp/fonts</dir>
  <cachedir>/tmp/fontconfig-cache</cachedir>

  <!-- Arial & Helvetica -> Arimo (exact metric match) -->
  <alias>
    <family>Arial</family>
    <prefer><family>Arimo</family></prefer>
  </alias>
  <alias>
    <family>Helvetica</family>
    <prefer><family>Arimo</family></prefer>
  </alias>
  <alias>
    <family>Helvetica Neue</family>
    <prefer><family>Arimo</family></prefer>
  </alias>

  <!-- Times New Roman -> Tinos (exact metric match) -->
  <alias>
    <family>Times New Roman</family>
    <prefer><family>Tinos</family></prefer>
  </alias>
  <alias>
    <family>Times</family>
    <prefer><family>Tinos</family></prefer>
  </alias>

  <!-- Georgia -> Gelasio (metric-compatible serif) -->
  <alias>
    <family>Georgia</family>
    <prefer><family>Gelasio</family></prefer>
  </alias>

  <!-- Calibri -> Carlito (exact metric match) -->
  <alias>
    <family>Calibri</family>
    <prefer><family>Carlito</family></prefer>
  </alias>

  <!-- Generic fallbacks -->
  <alias>
    <family>sans-serif</family>
    <prefer><family>Arimo</family><family>Inter</family></prefer>
  </alias>
  <alias>
    <family>serif</family>
    <prefer><family>Tinos</family><family>Gelasio</family></prefer>
  </alias>
</fontconfig>
EOF

# 4. Package layer zip
echo "==> Creating ${ZIP_PATH}..."
(cd "${WORK_DIR}" && zip -qr "${ZIP_PATH}" nodejs fonts)
ls -lh "${ZIP_PATH}"

if [[ "${LOCAL_ONLY}" == "true" ]]; then
  echo "==> Local build complete: ${ZIP_PATH}"
  exit 0
fi

# 5. Upload to S3 and publish Lambda Layer
echo "==> Uploading to s3://${S3_BUCKET}/${S3_KEY}..."
aws s3 cp "${ZIP_PATH}" "s3://${S3_BUCKET}/${S3_KEY}" \
  --profile "${AWS_PROFILE}" \
  --region "${AWS_REGION}"

echo "==> Publishing Lambda Layer '${LAYER_NAME}' in ${AWS_REGION}..."
LAYER_ARN="$(aws lambda publish-layer-version \
  --layer-name "${LAYER_NAME}" \
  --description "Chromium binary (@sparticuz/chromium) + metric-compatible resume fonts" \
  --content "S3Bucket=${S3_BUCKET},S3Key=${S3_KEY}" \
  --compatible-runtimes nodejs22.x \
  --region "${AWS_REGION}" \
  --profile "${AWS_PROFILE}" \
  --query 'LayerVersionArn' \
  --output text)"

echo "==> Published LayerVersionArn: ${LAYER_ARN}"
rm -rf "${WORK_DIR}"
