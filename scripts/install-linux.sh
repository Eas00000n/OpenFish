#!/usr/bin/env bash
set -euo pipefail

# OpenFish Linux / VPS setup script (Ubuntu/Debian, Oracle Linux/RHEL, or any 64-bit x86_64 / arm64 Linux with Node.js >= 22.18)
REPO_URL="https://github.com/Eas00000n/OpenFish.git"
DEFAULT_DIR="${OPENFISH_DIR:-$HOME/OpenFish}"
DATA_DIR="${OPENFISH_HOME:-$HOME/.openfish}"
WORKSPACE_DIR="${OPENFISH_WORKSPACE:-$HOME/OpenFish-files}"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
err()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; }

check_arch() {
  local arch
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64|aarch64|arm64)
      info "Architecture $arch (64-bit) OK"
      ;;
    *)
      err "OpenFish needs a 64-bit Linux (x86_64 or aarch64/arm64); detected $arch."
      echo "On Raspberry Pi, use the 64-bit Raspberry Pi OS (not the 32-bit one)."
      exit 1
      ;;
  esac
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    err "Node.js is not installed. OpenFish requires Node.js >= 22.18 on 64-bit x86_64 or arm64 Linux."
    echo "Install Node.js 22 LTS and git first:"
    echo "  Debian / Ubuntu (including 64-bit Raspberry Pi OS):"
    echo "    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -"
    echo "    sudo apt-get install -y nodejs git"
    echo "  Oracle Linux / RHEL:"
    echo "    curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo -E bash -"
    echo "    sudo dnf install -y nodejs git"
    exit 1
  fi

  local ver major minor
  ver="$(node -p 'process.versions.node')"
  major="$(echo "$ver" | cut -d. -f1)"
  minor="$(echo "$ver" | cut -d. -f2)"

  if (( major < 22 || (major == 22 && minor < 18) || (major == 23 && minor < 6) )); then
    err "Detected Node.js v${ver}, but OpenFish requires Node.js >= 22.18 (or >= 23.6; Node 23.0-23.5 does not enable TypeScript stripping by default)."
    exit 1
  fi
  info "Node.js v${ver} OK"
}

check_npm() {
  if ! command -v npm >/dev/null 2>&1; then
    err "npm is not installed. Please install Node.js 22 LTS with npm."
    exit 1
  fi
}

is_openfish_dir() {
  local dir="$1"
  [[ -f "$dir/package.json" && -f "$dir/src/main.ts" ]] && grep -q '"name"[[:space:]]*:[[:space:]]*"openfish"' "$dir/package.json"
}

prepare_repo() {
  if is_openfish_dir "$PWD"; then
    APP_DIR="$PWD"
    info "Using current OpenFish repository: $APP_DIR"
    return
  fi

  if ! command -v git >/dev/null 2>&1; then
    err "git is not installed. Install git or run this script inside an existing OpenFish checkout."
    exit 1
  fi

  if [[ -d "$DEFAULT_DIR/.git" ]] && is_openfish_dir "$DEFAULT_DIR"; then
    APP_DIR="$DEFAULT_DIR"
    info "Updating existing repository in $APP_DIR"
    git -C "$APP_DIR" pull --ff-only
  elif [[ -e "$DEFAULT_DIR" ]]; then
    err "$DEFAULT_DIR already exists and is not an OpenFish git repository."
    echo "Set OPENFISH_DIR to another path or run inside your OpenFish checkout."
    exit 1
  else
    APP_DIR="$DEFAULT_DIR"
    info "Cloning OpenFish into $APP_DIR"
    git clone "$REPO_URL" "$APP_DIR"
  fi
}

build_app() {
  info "Installing dependencies and building web UI..."
  (cd "$APP_DIR" && npm install --no-audit --no-fund && npm run build -w web)
  mkdir -p "$DATA_DIR" "$WORKSPACE_DIR"
}

print_next_steps() {
  local node_bin run_user
  node_bin="$(command -v node)"
  run_user="$(id -un)"

  cat <<EOF

OpenFish is built and ready to run!

Quick foreground start:
  cd "$APP_DIR"
  OPENFISH_HOME="$DATA_DIR" OPENFISH_WORKSPACE="$WORKSPACE_DIR" OPENFISH_LAN="${OPENFISH_LAN:-1}" \\
    "$node_bin" --disable-warning=ExperimentalWarning src/main.ts

Default web address: http://<your-server-ip>:5210
(If your VPS has a firewall or security group, allow TCP port 5210 or put it behind a reverse proxy with HTTPS.)

First-time remote pairing (run locally on the VPS to get the 6-digit PIN):
  curl -s http://127.0.0.1:5210/api/pair

Once running, you can connect from:
  - Web browser (desktop or mobile)
  - Android client (LAN / server sync mode)
  - Telegram, QQ, or WeChat (configured inside Settings -> Chat apps)

Optional: run 24/7 with systemd
--------------------------------
Create /etc/systemd/system/openfish.service with:

[Unit]
Description=OpenFish personal agent server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${run_user}
WorkingDirectory=${APP_DIR}
Environment=OPENFISH_HOME=${DATA_DIR}
Environment=OPENFISH_WORKSPACE=${WORKSPACE_DIR}
Environment=OPENFISH_LAN=${OPENFISH_LAN:-1}
Environment=NODE_ENV=production
ExecStart=${node_bin} --disable-warning=ExperimentalWarning src/main.ts
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target

Then enable and start the service:
  sudo systemctl daemon-reload
  sudo systemctl enable --now openfish
  sudo systemctl status openfish

View logs:
  sudo journalctl -u openfish -f
EOF
}

main() {
  check_arch
  check_node
  check_npm
  prepare_repo
  build_app
  print_next_steps
}

main "$@"
