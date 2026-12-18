#!/usr/bin/env bash
# ==============================================================================
# Lattice One-Line Project Initializer (Unified Organism)
#
# Two modes:
#
#   NEW REPO (default when a <repo-name> is given):
#     Creates a new GitHub repository from the public NESDUB/lattice template,
#     stamps project metadata, compiles rules, pushes to main, and optionally
#     applies the main Branch Ruleset on public repos. Requires: gh, bun, git.
#
#   ADOPT (--adopt, or no <repo-name> while inside an existing git repo):
#     Pulls the unified Lattice harness files into your EXISTING repo in-place,
#     stamps metadata, and compiles rules. Never creates a GitHub
#     repo, never commits or pushes, and never touches your src/, tests/,
#     README.md, package.json, or bun.lock. Requires: git, bun, curl.
# ==============================================================================

set -euo pipefail

TEMPLATE="NESDUB/lattice"
VISIBILITY="--private"
IS_PUBLIC=false
REPO_NAME=""
DISPLAY_NAME=""
OWNER=""
LAYERS="schema,core,actions,ui"
ADOPT=false
FORCE=false

HARNESS_FILES=(
  "AGENTS.md"
  "CLAUDE.md"
  "GEMINI.md"
  ".claude/settings.json"
  "lattice/axioms.json"
  "lattice/decisions.json"
  "lattice/active-rules.json"
  "lattice/map.json"
  "lattice/frontier.json"
  "scripts/lattice.ts"
  "scripts/composition/protocol.mjs"
  "scripts/composition/interchange.mjs"
  "scripts/composition/workflow.mjs"
  "scripts/composition/cli.mjs"
  "scripts/composition/upgrade.mjs"
  "lattice/components.json"
  "lattice/protocols/composability.md"
  "lattice/protocols/delegation.md"
  "skills/lattice/SKILL.md"
  "skills/lattice-delegate-html/SKILL.md"
  "skills/lattice-component-import/SKILL.md"
  ".github/CODEOWNERS"
  ".github/workflows/export-bundle.yml"
)

print_usage() {
  cat <<'EOF'
Usage:
  # New repo from the template:
  curl -fsSL https://raw.githubusercontent.com/NESDUB/lattice/main/init.sh | bash -s -- <repo-name> [options]

  # Adopt Lattice into your current repo (run from inside it):
  curl -fsSL https://raw.githubusercontent.com/NESDUB/lattice/main/init.sh | bash -s -- --adopt [options]

Options:
  --adopt               Adopt Lattice in-place into the current git repo
  --force               (adopt) Overwrite non-Lattice conflicts only; existing Lattice projects use safe local upgrade
  --public              (new) Create a public repository (also enables Branch Ruleset)
  --private             (new) Create a private repository (default)
  --name "<Name>"       Display name for AGENTS.md & axioms.json (default: derived)
  --owner <handle>      GitHub username/org (default: auto-detected)
  --layers <a,b,c>      Acyclic layer order (default: schema,core,actions,ui)
  --template <org/repo> Source template repository (default: NESDUB/lattice)
  -h, --help            Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)  print_usage; exit 0 ;;
    --adopt)    ADOPT=true; shift ;;
    --force)    FORCE=true; shift ;;
    --public)   VISIBILITY="--public"; IS_PUBLIC=true; shift ;;
    --private)  VISIBILITY="--private"; IS_PUBLIC=false; shift ;;
    --name)
      [[ $# -ge 2 ]] || { echo "Error: --name requires a value." >&2; exit 1; }
      DISPLAY_NAME="$2"; shift 2 ;;
    --owner)
      [[ $# -ge 2 ]] || { echo "Error: --owner requires a value." >&2; exit 1; }
      OWNER="${2#@}"; shift 2 ;;
    --layers)
      [[ $# -ge 2 ]] || { echo "Error: --layers requires a value." >&2; exit 1; }
      LAYERS="$2"; shift 2 ;;
    --template)
      [[ $# -ge 2 ]] || { echo "Error: --template requires a value." >&2; exit 1; }
      TEMPLATE="$2"; shift 2 ;;
    -*)
      echo "Error: Unknown option '$1'." >&2; print_usage >&2; exit 1 ;;
    *)
      if [[ -z "$REPO_NAME" ]]; then
        REPO_NAME="$1"
      else
        echo "Error: Unexpected argument '$1'." >&2; print_usage >&2; exit 1
      fi
      shift ;;
  esac
done

run_new_mode() {
  if [[ ! "$REPO_NAME" =~ ^[a-zA-Z0-9._-]+$ ]]; then
    echo "Error: Invalid repo name '$REPO_NAME'. Use letters, numbers, '.', '_', or '-'." >&2
    exit 1
  fi

  for tool in gh bun git; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "Error: Required tool '$tool' is not installed or not in PATH." >&2
      exit 1
    fi
  done

  if ! gh auth status >/dev/null 2>&1; then
    echo "Error: GitHub CLI is not authenticated. Run 'gh auth login' first." >&2
    exit 1
  fi

  if [[ -e "$REPO_NAME" ]]; then
    echo "Error: Target directory './$REPO_NAME' already exists." >&2
    exit 1
  fi

  if [[ -z "$OWNER" ]]; then
    OWNER="$(gh api user -q .login)"
  fi

  if [[ -z "$DISPLAY_NAME" ]]; then
    DISPLAY_NAME="$(printf '%s' "$REPO_NAME" | tr '_-' ' ' | awk '{for(i=1;i<=NF;i++) $i=toupper(substr($i,1,1)) substr($i,2)}1')"
  fi

  local FULL_REPO="${OWNER}/${REPO_NAME}"

  echo "==> Creating ${FULL_REPO} from ${TEMPLATE} (${VISIBILITY#--})..."
  gh repo create "$FULL_REPO" --template "$TEMPLATE" "$VISIBILITY" --clone

  cd "$REPO_NAME"

  if [[ ! -f "scripts/lattice.ts" ]]; then
    echo "==> Waiting for template files to finish populating on GitHub..."
    for _ in 1 2 3 4 5 6; do
      sleep 2
      if git fetch origin main >/dev/null 2>&1; then
        git checkout -B main origin/main >/dev/null 2>&1 || true
      fi
      [[ -f "scripts/lattice.ts" ]] && break
    done
  fi

  if [[ ! -f "scripts/lattice.ts" ]]; then
    echo "Error: Template files did not appear in ./$REPO_NAME. Run 'git pull' inside the folder and retry." >&2
    exit 1
  fi

  rm -f init.sh
  chmod +x scripts/lattice.ts 2>/dev/null || true

  echo "==> Stamping Lattice metadata (${DISPLAY_NAME} | @${OWNER} | ${LAYERS})..."
  bun run scripts/lattice.ts init \
    --name "$DISPLAY_NAME" \
    --owner "$OWNER" \
    --layers "$LAYERS"

  echo "==> Committing & pushing initial Lattice baseline to main..."
  git add -A
  if ! git diff --cached --quiet; then
    git commit -m "chore: initialize ${DISPLAY_NAME} with Lattice"
    git push -u origin main
  fi

  if [[ "$IS_PUBLIC" == true ]]; then
    echo "==> Applying Lattice Main Trust Wall ruleset (public repo)..."
    if gh api --method POST "repos/${FULL_REPO}/rulesets" --input - >/dev/null 2>&1 <<'EOF'
{
  "name": "Lattice Main Trust Wall",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [
    {
      "actor_id": 5,
      "actor_type": "RepositoryRole",
      "bypass_mode": "pull_request"
    }
  ],
  "conditions": {
    "ref_name": {
      "include": ["~DEFAULT_BRANCH"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": false,
        "required_approving_review_count": 1,
        "required_review_thread_resolution": true
      }
    }
  ]
}
EOF
    then
      echo "    Ruleset enabled on main."
    else
      echo "    Skipped ruleset (requires public repo or GitHub Pro)."
    fi
  fi


  echo ""
  echo "Lattice initialized successfully!"
  echo "  Repo:   https://github.com/${FULL_REPO}"
  echo "  Local:  $(pwd)"
  echo "  Next:   cd ${REPO_NAME}"
}

run_adopt_mode() {
  for tool in git bun curl; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "Error: Required tool '$tool' is not installed or not in PATH." >&2
      exit 1
    fi
  done

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "Error: Adopt mode must be run inside an existing git repository." >&2
    exit 1
  fi

  local REPO_ROOT
  REPO_ROOT="$(git rev-parse --show-toplevel)"
  cd "$REPO_ROOT"

  if [[ -f lattice/axioms.json || -f lattice/decisions.json || -f lattice/frontier.json ]]; then
    echo "Existing Lattice governance detected. Use the evolved template local upgrade.mjs instead; --force will not reset project state." >&2
    exit 1
  fi

  local conflicts=()
  local f
  for f in "${HARNESS_FILES[@]}"; do
    [[ -e "$f" ]] && conflicts+=("$f")
  done
  if [[ ${#conflicts[@]} -gt 0 && "$FORCE" != true ]]; then
    echo "Error: The following Lattice harness files already exist:" >&2
    for f in "${conflicts[@]}"; do echo "  - $f" >&2; done
    echo "Re-run with --force to overwrite them (your src/, tests/, README, and manifest are never touched)." >&2
    exit 1
  fi

  local base="https://raw.githubusercontent.com/${TEMPLATE}/main"
  echo "==> Fetching unified Lattice harness from ${TEMPLATE}@main..."
  for f in "${HARNESS_FILES[@]}"; do
    mkdir -p "$(dirname "$f")"
    if ! curl -fsSL "$base/$f" -o "$f"; then
      echo "Error: Failed to fetch '$f' from $base." >&2
      exit 1
    fi
    echo "    + $f"
  done
  chmod +x scripts/lattice.ts

  if [[ -z "$DISPLAY_NAME" ]]; then
    DISPLAY_NAME="$(basename "$REPO_ROOT" | tr '_-' ' ' | awk '{for(i=1;i<=NF;i++) $i=toupper(substr($i,1,1)) substr($i,2)}1')"
  fi

  if [[ -z "$OWNER" ]]; then
    local remote_url
    remote_url="$(git remote get-url origin 2>/dev/null || true)"
    if [[ -n "$remote_url" ]]; then
      OWNER="$(printf '%s' "$remote_url" | sed -E 's#^(git@[^:]+:|https?://[^/]+/)([^/]+)/.*#\2#')"
      [[ "$OWNER" =~ ^[A-Za-z0-9._-]+$ ]] || OWNER=""
    fi
    if [[ -z "$OWNER" ]] && command -v gh >/dev/null 2>&1; then
      OWNER="$(gh api user -q .login 2>/dev/null || true)"
    fi
  fi

  if [[ ! -f .gitignore ]] || ! grep -qxF '.lattice/' .gitignore; then
    printf '%s\n' '.lattice/' >> .gitignore
    echo "    + .lattice/ appended to .gitignore"
  fi

  echo "==> Stamping Lattice metadata (${DISPLAY_NAME}${OWNER:+ | @$OWNER} | ${LAYERS})..."
  local init_args=(init --name "$DISPLAY_NAME")
  [[ -n "$OWNER" ]] && init_args+=(--owner "$OWNER")
  init_args+=(--layers "$LAYERS")

  local verify_note=""
  if ! bun run scripts/lattice.ts "${init_args[@]}"; then
    verify_note="  Note:   Governance files reported issues above. Review lattice/decisions.json and lattice/axioms.json."
  fi

  echo ""
  echo "Lattice adopted into this repo!"
  echo "  Local:  $REPO_ROOT"
  [[ -n "$verify_note" ]] && echo "$verify_note"
  echo ""
  echo "Nothing was committed or pushed. Next steps:"
  echo "  1) Review additions:      git status"
  echo "  2) Customize North Star:  lattice/axioms.json (concept, pillars, non_goals, layer_order)"
  echo "     (the concept may evolve: change it with an entry appended to concept_history)"
  echo "  3) Set Horizon Map:       lattice/map.json + lattice/frontier.json"
  echo "  4) Commit & push:         git add -A && git commit -m 'chore: adopt Lattice harness'"
}

if [[ "$ADOPT" == true && -n "$REPO_NAME" ]]; then
  echo "Error: --adopt operates in-place and cannot be combined with a <repo-name>." >&2
  exit 1
fi

if [[ "$ADOPT" == true ]]; then
  run_adopt_mode
elif [[ -n "$REPO_NAME" ]]; then
  run_new_mode
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  run_adopt_mode
else
  echo "Error: Missing required <repo-name> (and not inside a git repository to adopt)." >&2
  print_usage >&2
  exit 1
fi
