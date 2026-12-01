#!/usr/bin/env bash
# Empacota só os arquivos do site em dist/divisor-de-video-site.zip (pronto para hospedar).
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist/site
cp -r index.html src vendor dist/site/
(cd dist/site && zip -qr ../divisor-de-video-site.zip .)
echo "dist/divisor-de-video-site.zip"
