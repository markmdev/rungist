export const INSTALL_SCRIPT = `#!/bin/sh
set -eu

source=github:markmdev/rungist
for tool in git node npm; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required command: $tool" >&2; exit 1; }
done
node -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1)' || { echo 'Node.js 22+ is required.' >&2; exit 1; }

base="$HOME/.local/share"
bin="$HOME/.local/bin"
target="$base/rungist"
for held in "$target" "$bin/rungist" "$bin/howicooked"; do
  if [ -e "$held" ] || [ -L "$held" ]; then
    echo "$held already exists; move the existing installation first." >&2
    exit 1
  fi
done
mkdir -p "$base" "$bin"
tmp=$(mktemp -d "$base/rungist.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
if [ -n "\${RUNGIST_REF:-}" ]; then
  git clone --depth 1 --branch "$RUNGIST_REF" https://github.com/markmdev/rungist.git "$tmp/source"
else
  git clone --depth 1 https://github.com/markmdev/rungist.git "$tmp/source"
fi
(cd "$tmp/source" && npm ci --ignore-scripts && npm run build)
chmod +x "$tmp/source/packages/cli/dist/bin.js"
mv "$tmp/source" "$target"
ln -s "$target/packages/cli/dist/bin.js" "$bin/rungist"
ln -s "$target/packages/cli/dist/bin.js" "$bin/howicooked"
printf '%s\\n' "Installed $source as $bin/howicooked and $bin/rungist. Ensure $bin is on PATH."
`;
